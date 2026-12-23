import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financePreferences,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  type EmailChannelConfig,
  type NotificationEvent,
  notificationChannels,
  notificationQueue,
  notificationRules,
} from "@/lib/db/schema/notifications";
import { sendEmail } from "@/lib/email";
import { isReservedEmail } from "@/lib/email-domains";
import {
  cycleReport,
  loadAccountsBrief,
  loadCardDues,
  loadCategoryNodes,
  loadCycles,
  loadPrefs,
} from "@/lib/finance/analytics";
import { isFee } from "@/lib/finance/categorize";
import { cycleAt, formatDay } from "@/lib/finance/cycle";
import { financeDayKey, formatMoney, toWallClock } from "@/lib/finance/model";
import {
  DEFAULT_FINANCE_PREFS,
  prefsOrDefault,
} from "@/lib/finance/preferences";
import { newNotificationChannelId, newNotificationRuleId } from "@/lib/ids";
import { getNotificationSettings } from "@/lib/settings/store";

/**
 * Notifications: a Drive connector needing reauth, and the finance alerts
 * (budget, large spend, fees, card bills due).
 *
 * One worker tick scans each event's own source of truth (`audit_logs`, the
 * finance tables) for candidates in a bounded lookback window, then asks
 * `notify` to send — which is also where dedup and throttling live, in
 * `notification_sends`. A condition that persists costs at most one email
 * per `throttleMinutes`, not one per tick.
 *
 * Every account gets a default email channel and every rule enabled,
 * provisioned lazily the first time this tick has anything to tell them —
 * there is no setup step before notifications start working.
 */

/** How far back each event's source table is scanned. Wider than the tick
 * interval so a slow tick or a brief worker gap never misses a candidate. */
const LOOKBACK_MS = 60 * 60_000;

const DEFAULT_THROTTLE_MINUTES: Record<NotificationEvent, number> = {
  // Keyed by the Google connection, so it recurs while the grant stays
  // revoked and needs a real throttle.
  connector_needs_reauth: 720,
  // Keyed by a budget line and threshold, a transaction, or a card's due
  // date, so each is one-shot; the throttle is a backstop.
  finance_budget: 1440,
  finance_large_spend: 1440,
  finance_fee: 1440,
  finance_card_due: 1440,
};

type ResolvedRule = {
  ruleId: string;
  userId: string;
  event: NotificationEvent;
  throttleMinutes: number;
  toEmail: string;
  /** Whether the owner's daily summary is on. Off means non-urgent alerts
   * are not emailed, so they are not even queued. */
  summaryEnabled: boolean;
};

/** Always emailed at once, grouped per recipient per tick. */
const URGENT_EVENTS: ReadonlySet<NotificationEvent> = new Set([
  "connector_needs_reauth",
]);

/** An overdue card bill is urgent; the reminder before the date is not. */
function isUrgent(event: NotificationEvent, dedupeKey: string) {
  return (
    URGENT_EVENTS.has(event) ||
    (event === "finance_card_due" && dedupeKey.endsWith(":overdue"))
  );
}

/** One alert as a headline and an html body, so it can stand alone or be one
 * line of a combined email. */
type Content = { title: string; body: string };

type OwnerRules = Map<NotificationEvent, ResolvedRule>;

/** One tick's worth of caching, so an owner with several candidates in the
 * same run only provisions and re-fetches their rules once. */
class RuleCache {
  private byOwner = new Map<string, Promise<OwnerRules>>();

  get(ownerId: string): Promise<OwnerRules> {
    let entry = this.byOwner.get(ownerId);
    if (!entry) {
      entry = loadOwnerRules(ownerId);
      this.byOwner.set(ownerId, entry);
    }
    return entry;
  }
}

async function fetchOwnerRules(ownerId: string) {
  return db
    .select({
      id: notificationRules.id,
      event: notificationRules.event,
      throttleMinutes: notificationRules.throttleMinutes,
      enabled: notificationRules.enabled,
      channelConfig: notificationChannels.config,
      ownerEmail: user.email,
    })
    .from(notificationRules)
    .innerJoin(
      notificationChannels,
      eq(notificationRules.channelId, notificationChannels.id),
    )
    .innerJoin(user, eq(notificationRules.userId, user.id))
    .where(eq(notificationRules.userId, ownerId));
}

/** Every account gets one email channel, defaulting to its own login
 * address, and every rule enabled at the defaults above. */
async function provisionDefaults(ownerId: string) {
  await db.transaction(async (tx) => {
    // Guards against a second, overlapping tick provisioning twice; two
    // candidates for the same owner within one tick share the same
    // in-flight promise via RuleCache and never race each other.
    const [existing] = await tx
      .select({ id: notificationChannels.id })
      .from(notificationChannels)
      .where(eq(notificationChannels.userId, ownerId))
      .limit(1);
    if (existing) return;

    const channelId = newNotificationChannelId();
    await tx.insert(notificationChannels).values({
      id: channelId,
      userId: ownerId,
      type: "email",
      config: {},
    });
    await tx.insert(notificationRules).values(
      (Object.keys(DEFAULT_THROTTLE_MINUTES) as NotificationEvent[]).map(
        (event) => ({
          id: newNotificationRuleId(),
          userId: ownerId,
          event,
          channelId,
          throttleMinutes: DEFAULT_THROTTLE_MINUTES[event],
        }),
      ),
    );
  });
}

/**
 * An account provisioned before an event existed has no rule for it. Adds
 * the missing ones, enabled, on the account's first channel; a rule the
 * owner switched off is still a row, so it stays off.
 */
async function provisionMissing(
  ownerId: string,
  rows: Awaited<ReturnType<typeof fetchOwnerRules>>,
) {
  const have = new Set(rows.map((row) => row.event));
  const missing = (
    Object.keys(DEFAULT_THROTTLE_MINUTES) as NotificationEvent[]
  ).filter((event) => !have.has(event));
  if (missing.length === 0) return false;
  const [channel] = await db
    .select({ id: notificationChannels.id })
    .from(notificationChannels)
    .where(eq(notificationChannels.userId, ownerId))
    .limit(1);
  if (!channel) return false;
  await db.insert(notificationRules).values(
    missing.map((event) => ({
      id: newNotificationRuleId(),
      userId: ownerId,
      event,
      channelId: channel.id,
      throttleMinutes: DEFAULT_THROTTLE_MINUTES[event],
    })),
  );
  return true;
}

async function loadOwnerRules(ownerId: string): Promise<OwnerRules> {
  let rows = await fetchOwnerRules(ownerId);
  if (rows.length === 0) {
    await provisionDefaults(ownerId);
    rows = await fetchOwnerRules(ownerId);
  } else if (await provisionMissing(ownerId, rows)) {
    rows = await fetchOwnerRules(ownerId);
  }

  const [prefRow] = await db
    .select({ summaryEnabled: financePreferences.summaryEnabled })
    .from(financePreferences)
    .where(eq(financePreferences.userId, ownerId));
  const summaryEnabled = prefsOrDefault(prefRow).summaryEnabled;

  const resolved: OwnerRules = new Map();
  for (const row of rows) {
    if (!row.enabled) continue;
    const config = row.channelConfig as EmailChannelConfig | null;
    const toEmail = config?.email || row.ownerEmail;
    // A made-up or reserved domain only bounces: queue nothing for it.
    if (isReservedEmail(toEmail)) continue;
    resolved.set(row.event, {
      ruleId: row.id,
      userId: ownerId,
      event: row.event,
      throttleMinutes: row.throttleMinutes,
      toEmail,
      summaryEnabled,
    });
  }
  return resolved;
}

/**
 * Queues one alert for (rule, dedupeKey), unless one was already queued
 * inside the rule's throttle window. The claim in `notification_sends` is one
 * insert-if-not-exists statement so two overlapping ticks racing the same key
 * can't both queue it, and it is what keeps an alert from being queued again
 * after its email went out. If the queue insert then fails the claim is
 * rolled back so the next tick can retry. Nothing is sent here: urgent alerts
 * go out at the end of the tick, the rest in the person's daily summary.
 */
async function notify(
  rule: ResolvedRule,
  dedupeKey: string,
  subject: string,
  content: Content,
): Promise<boolean> {
  const urgent = isUrgent(rule.event, dedupeKey);
  // With the summary off, non-urgent alerts are not emailed at all.
  if (!urgent && !rule.summaryEnabled) return false;

  const result = await db.execute<{ id: number }>(sql`
    INSERT INTO notification_sends (rule_id, dedupe_key)
    SELECT ${rule.ruleId}, ${dedupeKey}
    WHERE NOT EXISTS (
      SELECT 1 FROM notification_sends
      WHERE rule_id = ${rule.ruleId}
        AND dedupe_key = ${dedupeKey}
        AND sent_at > now() - (${rule.throttleMinutes} || ' minutes')::interval
    )
    RETURNING id
  `);
  if (result.rows.length === 0) return false;

  try {
    await db.insert(notificationQueue).values({
      userId: rule.userId,
      ruleId: rule.ruleId,
      event: rule.event,
      dedupeKey,
      toEmail: rule.toEmail,
      urgent,
      subject,
      title: content.title,
      body: content.body,
    });
    return true;
  } catch (error) {
    await db.execute(
      sql`DELETE FROM notification_sends WHERE id = ${result.rows[0].id}`,
    );
    console.error(
      "[notify] could not queue an alert, claim rolled back",
      error,
    );
    return false;
  }
}

function appUrl() {
  return (process.env.NEXT_PUBLIC_APP_URL ?? process.env.APP_URL ?? "").replace(
    /\/+$/,
    "",
  );
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function alertOf(title: string, body: string): Content {
  return { title, body };
}

function emailShell(title: string, body: string): string {
  return `<p><strong>${title}</strong></p>${body}`;
}

async function notifyNeedsReauthConnectors(cache: RuleCache, since: Date) {
  const rows = await db
    .select({
      userId: auditLogs.userId,
      targetId: auditLogs.targetId,
      metadata: auditLogs.metadata,
    })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, "google.needs_reauth"),
        gt(auditLogs.createdAt, since),
      ),
    );

  let sent = 0;
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.userId || !row.targetId) continue;
    // Several failed calls to the same connection can each audit their own
    // row inside one lookback window; the dedupe key is the connection, not
    // the audit row, so only the first needs to reach notify.
    const dedupeKey = `connector_needs_reauth:${row.targetId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const rules = await cache.get(row.userId);
    const rule = rules.get("connector_needs_reauth");
    if (!rule) continue;

    const metadata = row.metadata as { email?: unknown } | null;
    const email =
      metadata && typeof metadata.email === "string" ? metadata.email : "";
    const ok = await notify(
      rule,
      dedupeKey,
      "A storage connector needs reconnecting",
      alertOf(
        "Reconnect a connector",
        `${email ? `The Google Drive connection for ${escapeHtml(email)}` : "A Google Drive connection"} ` +
          "needs reauthorization before bills can be saved to it again. " +
          `<a href="${appUrl()}/app/admin/connectors">Reconnect it</a>.`,
      ),
    );
    if (ok) sent++;
  }
  return sent;
}

/** How many days ahead a card bill is flagged. */
const CARD_DUE_DAYS = 3;

/**
 * Finance alerts, per owner with any account: a budget line crossing the
 * owner's warning share or going over, a single large spend, a bank or card
 * charge, and a card bill due within three days that hasn't been paid.
 * Spends and charges are keyed by transaction and only rows recorded in the
 * lookback window are looked at, so each is sent once.
 */
async function notifyFinance(cache: RuleCache, since: Date, now: Date) {
  const owners = await db
    .selectDistinct({ userId: financeAccounts.userId })
    .from(financeAccounts);
  let sent = 0;
  const link = (path: string) => `${appUrl()}/app/finance${path}`;

  for (const { userId } of owners) {
    const rules = await cache.get(userId);
    const [prefs, cycles, nodes] = await Promise.all([
      loadPrefs(userId),
      loadCycles(userId),
      loadCategoryNodes(userId),
    ]);
    const name = (id: string | null) =>
      (id && nodes.find((c) => c.id === id)?.name) || "Uncategorised";

    const budgetRule = rules.get("finance_budget");
    const cycle = cycleAt(cycles, now);
    if (budgetRule && cycle) {
      const report = await cycleReport(userId, cycles, cycle, nodes, now);
      for (const line of report.budget.lines) {
        if (line.planned <= 0) continue;
        const over = line.spent > line.planned;
        const warn = line.ratio * 100 >= prefs.budgetAlertPercent;
        if (!over && !warn) continue;
        const category = escapeHtml(name(line.categoryId));
        const ok = await notify(
          budgetRule,
          `finance_budget:${line.id}:${over ? "over" : "warn"}`,
          over
            ? `${name(line.categoryId)} is over budget`
            : `${name(line.categoryId)} has used ${Math.round(line.ratio * 100)}% of its budget`,
          alertOf(
            over ? `${category} is over budget` : `${category} is nearly spent`,
            `${escapeHtml(formatMoney(line.spent))} spent of ${escapeHtml(formatMoney(line.planned))}, ` +
              `with ${report.progress.daysLeft} ${report.progress.daysLeft === 1 ? "day" : "days"} of the cycle to go. ` +
              `<a href="${link("/settlement")}">See the budget</a>.`,
          ),
        );
        if (ok) sent++;
      }
    }

    const largeRule = rules.get("finance_large_spend");
    const feeRule = rules.get("finance_fee");
    if (largeRule || feeRule) {
      const feeIds = new Set(
        nodes
          .filter((c) => c.kind === "expense" && /charges|fees/i.test(c.name))
          .map((c) => c.id),
      );
      const t = financeTransactions;
      const recent = await db
        .select({
          id: t.id,
          amount: t.amount,
          description: t.description,
          counterparty: t.counterparty,
          categoryId: t.categoryId,
        })
        .from(t)
        .where(
          and(
            eq(t.userId, userId),
            eq(t.status, "confirmed"),
            eq(t.type, "transaction"),
            eq(t.direction, "debit"),
            gt(t.updatedAt, since),
          ),
        );
      for (const row of recent) {
        const what = escapeHtml(row.counterparty || row.description);
        const fee =
          (row.categoryId && feeIds.has(row.categoryId)) ||
          isFee(`${row.description} ${row.counterparty ?? ""}`);
        if (fee && feeRule) {
          const ok = await notify(
            feeRule,
            `finance_fee:${row.id}`,
            `A charge of ${formatMoney(row.amount)}: ${row.description}`,
            alertOf(
              "You paid a bank or card charge",
              `${what}: ${escapeHtml(formatMoney(row.amount))}. Late fees and interest are avoidable; ` +
                `ask the bank to waive a first one. <a href="${link("/transactions")}">See it</a>.`,
            ),
          );
          if (ok) sent++;
        } else if (largeRule && row.amount >= prefs.largeSpendThreshold) {
          const ok = await notify(
            largeRule,
            `finance_large_spend:${row.id}`,
            `Large spend: ${formatMoney(row.amount)} on ${row.counterparty || row.description}`,
            alertOf(
              "A large spend was recorded",
              `${what}: ${escapeHtml(formatMoney(row.amount))}, under ${escapeHtml(name(row.categoryId))}. ` +
                `<a href="${link("/transactions")}">See it</a>.`,
            ),
          );
          if (ok) sent++;
        }
      }
    }

    const dueRule = rules.get("finance_card_due");
    if (dueRule) {
      const today = financeDayKey(now);
      const accounts = await loadAccountsBrief(userId);
      const dues = await loadCardDues(userId, accounts, today);
      for (const card of accounts) {
        const due = dues.get(card.id);
        if (!due || due.paid || due.daysLeft > CARD_DUE_DAYS) continue;
        const amount = escapeHtml(formatMoney(due.remaining));
        // Overdue is its own alert: the reminder before the date may have
        // gone out already, and this one is more urgent.
        const ok = await notify(
          dueRule,
          `finance_card_due:${card.id}:${due.dueDay}${due.overdue ? ":overdue" : ""}`,
          due.overdue
            ? `${card.name} bill is overdue`
            : `${card.name} bill due ${formatDay(due.dueDay)}`,
          alertOf(
            due.overdue
              ? `${escapeHtml(card.name)}: ${amount} was due ${formatDay(due.dueDay)}`
              : `${escapeHtml(card.name)}: ${amount} due ${formatDay(due.dueDay)}`,
            (due.paidSince > 0
              ? `${escapeHtml(formatMoney(due.paidSince))} of the ${escapeHtml(formatMoney(due.billed))} statement is paid. `
              : "") +
              (due.overdue
                ? "Pay the rest now to limit the late fee and interest. "
                : "Pay it in full before the due date to avoid a late fee and interest. ") +
              `<a href="${link("/settlement")}">Open the settlement</a>.`,
          ),
        );
        if (ok) sent++;
      }
    }
  }
  return sent;
}

export type NotifyStats = {
  connectorNeedsReauth: number;
  finance: number;
  /** Urgent emails sent this tick: one per recipient. */
  urgentEmails: number;
  /** Daily summaries sent this tick. */
  summaries: number;
};

type Queued = typeof notificationQueue.$inferSelect;

const bullet = (q: Queued) =>
  `<li><strong>${q.title}</strong><br>${q.body}</li>`;

/**
 * Emails every urgent alert still waiting, one email per recipient. The rows
 * are claimed (`sent_at`) before sending and given back if the send fails, so
 * two workers can't both send them and a failed send is retried next tick.
 */
/**
 * Where each queued alert should go now: its rule's current recipient, only
 * for rules that still exist and are enabled and whose address is a real
 * one. An alert whose rule was switched off or deleted after it was queued,
 * or whose address is now reserved, maps to nothing and is dropped.
 */
async function liveRecipients(
  rows: readonly Queued[],
): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.ruleId))];
  if (ids.length === 0) return new Map();
  const found = await db
    .select({
      id: notificationRules.id,
      enabled: notificationRules.enabled,
      channelConfig: notificationChannels.config,
      ownerEmail: user.email,
    })
    .from(notificationRules)
    .innerJoin(
      notificationChannels,
      eq(notificationRules.channelId, notificationChannels.id),
    )
    .innerJoin(user, eq(notificationRules.userId, user.id))
    .where(inArray(notificationRules.id, ids));
  const live = new Map<string, string>();
  for (const row of found) {
    if (!row.enabled) continue;
    const config = row.channelConfig as EmailChannelConfig | null;
    const to = config?.email || row.ownerEmail;
    if (!isReservedEmail(to)) live.set(row.id, to);
  }
  return live;
}

/** Splits alerts by where they go now; alerts with no live rule are left out. */
async function byRecipient(rows: Queued[]): Promise<Map<string, Queued[]>> {
  const live = await liveRecipients(rows);
  const groups = new Map<string, Queued[]>();
  for (const row of rows) {
    const to = live.get(row.ruleId);
    if (to) groups.set(to, [...(groups.get(to) ?? []), row]);
  }
  return groups;
}

async function flushUrgent(): Promise<number> {
  const claimed = await db
    .update(notificationQueue)
    .set({ sentAt: new Date() })
    .where(
      and(eq(notificationQueue.urgent, true), isNull(notificationQueue.sentAt)),
    )
    .returning();
  const groups = await byRecipient(claimed);
  let sent = 0;
  for (const [to, rows] of groups) {
    rows.sort((x, y) => x.id - y.id);
    const one = rows.length === 1;
    const subject = one ? rows[0].subject : `${rows.length} urgent alerts`;
    const html = one
      ? emailShell(rows[0].title, `<p>${rows[0].body}</p>`)
      : emailShell(
          `${rows.length} urgent alerts`,
          `<ul>${rows.map(bullet).join("")}</ul>`,
        );
    try {
      await sendEmail({ to, subject, html });
      sent++;
    } catch (error) {
      await db
        .update(notificationQueue)
        .set({ sentAt: null })
        .where(
          inArray(
            notificationQueue.id,
            rows.map((r) => r.id),
          ),
        );
      console.error("[notify] urgent email failed, will retry", error);
    }
  }
  return sent;
}

const GROUPS: { title: string; label: string; events: NotificationEvent[] }[] =
  [
    { title: "Budget", label: "budget", events: ["finance_budget"] },
    { title: "Card bills", label: "card bills", events: ["finance_card_due"] },
    {
      title: "Large spends",
      label: "large spends",
      events: ["finance_large_spend"],
    },
    { title: "Fees", label: "fees", events: ["finance_fee"] },
  ];

/** The summary's subject and html for what is waiting, grouped by kind. */
export function buildSummary(rows: Queued[], day: string) {
  const known = new Set(GROUPS.flatMap((g) => g.events));
  const groups = [
    ...GROUPS,
    {
      title: "System",
      label: "system",
      events: [...new Set(rows.map((r) => r.event))].filter(
        (e) => !known.has(e),
      ),
    },
  ]
    .map((g) => ({
      ...g,
      rows: rows.filter((r) => g.events.includes(r.event)),
    }))
    .filter((g) => g.rows.length > 0);
  const parts = groups.map((g) => `${g.rows.length} ${g.label}`);
  const subject = `Your Finance summary · ${formatDay(day)}: ${parts.join(", ")}`;
  const html = emailShell(
    `Your Finance summary for ${formatDay(day)}`,
    groups
      .map(
        (g) =>
          `<p><strong>${g.title}</strong></p><ul>${g.rows.map(bullet).join("")}</ul>`,
      )
      .join(""),
  );
  return { subject, html };
}

/**
 * Sends each person's daily summary once the clock reaches their time. The
 * day is claimed with one upsert before anything is sent, so a restarted or
 * second worker can't send it twice; the claim is given back if the send
 * fails. Nothing is sent, and the day is not used up, when nothing is
 * waiting. A person who turned the summary off has their waiting alerts
 * dropped, not saved up for later.
 */
async function flushSummaries(now: Date): Promise<number> {
  const waiting = await db
    .selectDistinct({ userId: notificationQueue.userId })
    .from(notificationQueue)
    .where(
      and(
        eq(notificationQueue.urgent, false),
        isNull(notificationQueue.sentAt),
      ),
    );
  const day = financeDayKey(now);
  const clock = toWallClock(now).slice(11, 16);
  let sent = 0;
  for (const { userId } of waiting) {
    const [row] = await db
      .select()
      .from(financePreferences)
      .where(eq(financePreferences.userId, userId));
    const prefs = prefsOrDefault(row);
    if (!prefs.summaryEnabled) {
      await db
        .update(notificationQueue)
        .set({ sentAt: now })
        .where(
          and(
            eq(notificationQueue.userId, userId),
            eq(notificationQueue.urgent, false),
            isNull(notificationQueue.sentAt),
          ),
        );
      continue;
    }
    if (clock < prefs.summaryTime || row?.summaryLastDay === day) continue;

    const d = DEFAULT_FINANCE_PREFS;
    const claim = await db.execute(sql`
      INSERT INTO finance_preferences
        (user_id, large_spend_threshold, budget_alert_percent, small_spend_threshold, summary_last_day)
      VALUES (${userId}, ${d.largeSpendThreshold}, ${d.budgetAlertPercent}, ${d.smallSpendThreshold}, ${day})
      ON CONFLICT (user_id) DO UPDATE SET summary_last_day = ${day}
        WHERE finance_preferences.summary_last_day IS DISTINCT FROM ${day}
      RETURNING user_id
    `);
    if (claim.rows.length === 0) continue;
    const giveBack = () =>
      db
        .update(financePreferences)
        .set({ summaryLastDay: row?.summaryLastDay ?? null })
        .where(eq(financePreferences.userId, userId));

    const rows = await db
      .update(notificationQueue)
      .set({ sentAt: now })
      .where(
        and(
          eq(notificationQueue.userId, userId),
          eq(notificationQueue.urgent, false),
          isNull(notificationQueue.sentAt),
        ),
      )
      .returning();
    if (rows.length === 0) {
      // Nothing to say: no email, and the day stays free for later alerts.
      await giveBack();
      continue;
    }
    // One summary per recipient: alerts of a rule switched off since, or
    // now bound for a reserved address, are dropped, and the rest go to the
    // rule's address as it is now.
    const groups = await byRecipient(rows);
    let delivered = 0;
    for (const [to, mine] of groups) {
      mine.sort((x, y) => x.id - y.id);
      const { subject, html } = buildSummary(mine, day);
      try {
        await sendEmail({ to, subject, html });
        delivered++;
        sent++;
      } catch (error) {
        await db
          .update(notificationQueue)
          .set({ sentAt: null })
          .where(
            inArray(
              notificationQueue.id,
              mine.map((r) => r.id),
            ),
          );
        console.error("[notify] summary failed, will retry", error);
      }
    }
    // Nothing went out: free the day so the next tick retries. When some
    // recipients got theirs the day stays used, so they are not sent twice.
    if (delivered === 0) await giveBack();
  }
  return sent;
}

export async function runNotifyTick(now = new Date()): Promise<NotifyStats> {
  // A site admin switched alert emails off: send nothing and queue nothing.
  // Turning them back on only picks up the lookback window, so the time
  // they were off is not replayed as a burst.
  const { emailEnabled } = await getNotificationSettings();
  const none: NotifyStats = {
    connectorNeedsReauth: 0,
    finance: 0,
    urgentEmails: 0,
    summaries: 0,
  };
  if (!emailEnabled) return none;

  const cache = new RuleCache();
  const since = new Date(now.getTime() - LOOKBACK_MS);

  const stats: NotifyStats = {
    ...none,
    connectorNeedsReauth: await notifyNeedsReauthConnectors(cache, since),
    finance: await notifyFinance(cache, since, now),
  };
  stats.urgentEmails = await flushUrgent();
  stats.summaries = await flushSummaries(now);
  return stats;
}
