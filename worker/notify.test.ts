import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeInstitutions,
  financePreferences,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  notificationChannels,
  notificationQueue,
  notificationRules,
  notificationSends,
} from "@/lib/db/schema/notifications";
import { financeDayKey } from "@/lib/finance/model";
import {
  newAuditLogId,
  newFinanceAccountId,
  newFinanceInstitutionId,
  newFinanceTransactionId,
  newNotificationChannelId,
  newNotificationRuleId,
} from "@/lib/ids";

const sendEmail = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/email", () => ({
  sendEmail: (...args: unknown[]) => sendEmail(...args),
}));

// Imported after the mock so the module under test picks up the mocked
// sendEmail rather than the real nodemailer transport.
const { runNotifyTick } = await import("./notify");
const { setNotificationSettings } = await import("@/lib/settings/store");

beforeEach(async () => {
  sendEmail.mockClear();
  // Alerts left queued by an earlier test must not ride along in this one.
  await db.delete(notificationQueue);
});

/**
 * A real-looking address: reserved domains such as example.com are never
 * emailed. The summary time is set late so a test that runs in the evening
 * doesn't send a summary it isn't asking about.
 */
async function seedUser(
  options: {
    email?: string;
    summaryTime?: string;
    summaryEnabled?: boolean;
  } = {},
) {
  const id = randomUUID();
  await db.insert(user).values({
    id,
    name: "Test User",
    email: options.email ?? `${id}@notify-tests.dev`,
  });
  await db.insert(financePreferences).values({
    userId: id,
    largeSpendThreshold: 5_000_00,
    budgetAlertPercent: 80,
    smallSpendThreshold: 300_00,
    summaryTime: options.summaryTime ?? "23:59",
    summaryEnabled: options.summaryEnabled ?? true,
  });
  return id;
}

/** A moment today (India time) at the given clock. */
const at = (clock: string, plusDays = 0) =>
  new Date(
    new Date(`${financeDayKey(new Date())}T${clock}:00+05:30`).getTime() +
      plusDays * 86_400_000,
  );

/** Queues an alert by hand, for the summary tests. */
async function seedQueued(
  userId: string,
  event:
    | "finance_budget"
    | "finance_large_spend"
    | "finance_fee"
    | "finance_card_due"
    | "connector_needs_reauth",
  title: string,
  options: {
    /** The channel's address; the login's own when omitted. */
    channelEmail?: string;
    /** What the row says it was queued for (may be stale by send time). */
    queuedTo?: string;
    enabled?: boolean;
    urgent?: boolean;
  } = {},
) {
  const channelId = newNotificationChannelId();
  await db.insert(notificationChannels).values({
    id: channelId,
    userId,
    type: "email",
    config: options.channelEmail ? { email: options.channelEmail } : {},
  });
  const ruleId = newNotificationRuleId();
  await db.insert(notificationRules).values({
    id: ruleId,
    userId,
    event,
    channelId,
    throttleMinutes: 1440,
    enabled: options.enabled ?? true,
  });
  const [{ email }] = await db
    .select({ email: user.email })
    .from(user)
    .where(eq(user.id, userId));
  await db.insert(notificationQueue).values({
    userId,
    ruleId,
    event,
    dedupeKey: `${event}:${randomUUID()}`,
    toEmail: options.queuedTo ?? options.channelEmail ?? email,
    urgent: options.urgent ?? false,
    subject: title,
    title,
    body: "details",
  });
  return { ruleId, channelId };
}

/**
 * The audit row a Drive call writes when Google refuses the connection's
 * grant: the source the urgent `connector_needs_reauth` alert is read from.
 */
async function seedNeedsReauth(userId: string, connectionId = randomUUID()) {
  await db.insert(auditLogs).values({
    id: newAuditLogId(),
    actorType: "system",
    actorId: "google-drive",
    userId,
    action: "google.needs_reauth",
    targetType: "google_connection",
    targetId: connectionId,
    metadata: { email: "owner@example.com" },
  });
  return connectionId;
}

describe("runNotifyTick", () => {
  it("emails the account's own address when a connector needs reauth", async () => {
    const userId = await seedUser();
    await seedNeedsReauth(userId);

    const stats = await runNotifyTick();

    expect(stats.connectorNeedsReauth).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const call = sendEmail.mock.calls[0][0] as { to: string; html: string };
    expect(call.to).toContain("@notify-tests.dev");
    expect(call.html).toContain("owner@example.com");
  });

  it("sends nothing while a site admin has email notifications off", async () => {
    const userId = await seedUser();
    await seedNeedsReauth(userId);

    await setNotificationSettings({ emailEnabled: false }, userId);
    try {
      const stats = await runNotifyTick();
      expect(stats.connectorNeedsReauth).toBe(0);
      expect(sendEmail).not.toHaveBeenCalled();
    } finally {
      await setNotificationSettings({ emailEnabled: true }, userId);
    }

    const stats = await runNotifyTick();
    expect(stats.connectorNeedsReauth).toBe(1);
  });

  it("does not re-send within the throttle window", async () => {
    const userId = await seedUser();
    await seedNeedsReauth(userId);

    await runNotifyTick();
    const second = await runNotifyTick();

    expect(second.connectorNeedsReauth).toBe(0);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("dedupes several needs_reauth audit rows for the same connection", async () => {
    const userId = await seedUser();
    const connectionId = randomUUID();
    for (let i = 0; i < 3; i++) await seedNeedsReauth(userId, connectionId);

    const stats = await runNotifyTick();

    expect(stats.connectorNeedsReauth).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("records the send in notification_sends", async () => {
    const userId = await seedUser();
    const connectionId = await seedNeedsReauth(userId);

    await runNotifyTick();

    const sends = await db
      .select()
      .from(notificationSends)
      .where(
        eq(
          notificationSends.dedupeKey,
          `connector_needs_reauth:${connectionId}`,
        ),
      );
    expect(sends).toHaveLength(1);
  });
});

describe("finance alerts", () => {
  async function seedSpend(
    userId: string,
    amount: number,
    description: string,
  ) {
    const accountId = newFinanceAccountId();
    await db.insert(financeAccounts).values({
      id: accountId,
      userId,
      type: "cash",
      name: "Wallet",
    });
    const id = newFinanceTransactionId();
    await db.insert(financeTransactions).values({
      id,
      userId,
      accountId,
      direction: "debit",
      amount,
      occurredAt: new Date(),
      description,
    });
    return id;
  }

  it("flags a large spend once", async () => {
    const userId = await seedUser();
    const id = await seedSpend(userId, 12_000_00, "New phone");

    const first = await runNotifyTick();
    const second = await runNotifyTick();

    expect(first.finance).toBe(1);
    expect(second.finance).toBe(0);
    const sends = await db
      .select()
      .from(notificationSends)
      .where(eq(notificationSends.dedupeKey, `finance_large_spend:${id}`));
    expect(sends).toHaveLength(1);
  });

  it("flags a bank charge and leaves a small spend alone", async () => {
    const userId = await seedUser();
    const fee = await seedSpend(userId, 590_00, "Late payment fee");
    await seedSpend(userId, 120_00, "Coffee");

    const stats = await runNotifyTick();

    // Non-urgent: queued for the daily summary, not emailed now.
    expect(stats.finance).toBe(1);
    expect(sendEmail).not.toHaveBeenCalled();
    const [send] = await db
      .select()
      .from(notificationSends)
      .where(eq(notificationSends.dedupeKey, `finance_fee:${fee}`));
    expect(send).toBeDefined();
  });

  it("chases the rest of a part-paid card bill once it is overdue", async () => {
    const userId = await seedUser();
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000);
    const dayOfMonth = (date: Date) => Number(financeDayKey(date).slice(8, 10));
    // Statement 23 days ago, due 3 days ago.
    const cardId = newFinanceAccountId();
    const bankId = newFinanceAccountId();
    const institutionId = newFinanceInstitutionId();
    await db
      .insert(financeInstitutions)
      .values({ id: institutionId, userId, name: "Test Bank" });
    await db.insert(financeAccounts).values([
      {
        id: cardId,
        userId,
        institutionId,
        type: "credit_card",
        name: "Test Card",
        creditLimit: 100_000_00,
        // 20,000 billed, 8,000 paid since.
        balance: 12_000_00,
        statementDay: dayOfMonth(day(-23)),
        dueDay: dayOfMonth(day(-3)),
      },
      { id: bankId, userId, institutionId, type: "savings", name: "Bank" },
    ]);
    await db.insert(financeTransactions).values([
      {
        id: newFinanceTransactionId(),
        userId,
        accountId: cardId,
        direction: "debit",
        amount: 20_000_00,
        occurredAt: day(-30),
        description: "Laptop",
        // Older than the lookback, so it isn't also a new large spend.
        updatedAt: day(-30),
      },
      {
        id: newFinanceTransactionId(),
        userId,
        type: "bill_settlement",
        accountId: bankId,
        settledAccountId: cardId,
        direction: "debit",
        amount: 8_000_00,
        occurredAt: day(-10),
        description: "Card bill",
        updatedAt: day(-10),
      },
    ]);

    const stats = await runNotifyTick();

    expect(stats.finance).toBe(1);
    const [email] = sendEmail.mock.calls.at(-1) as [
      { subject: string; html: string },
    ];
    expect(email.subject).toBe("Test Card bill is overdue");
    expect(email.html).toContain("12,000");
    expect(email.html).toContain("8,000");
  });

  it("adds new events to an account provisioned before they existed", async () => {
    const userId = await seedUser();
    const channelId = newNotificationChannelId();
    await db
      .insert(notificationChannels)
      .values({ id: channelId, userId, type: "email", config: {} });
    await db.insert(notificationRules).values({
      id: newNotificationRuleId(),
      userId,
      event: "connector_needs_reauth",
      channelId,
      throttleMinutes: 1440,
    });
    await seedSpend(userId, 9_000_00, "Flight");

    const stats = await runNotifyTick();

    expect(stats.finance).toBe(1);
    const rules = await db
      .select({ event: notificationRules.event })
      .from(notificationRules)
      .where(eq(notificationRules.userId, userId));
    expect(rules.map((r) => r.event)).toContain("finance_large_spend");
  });
});

describe("urgent alerts", () => {
  it("honours a disabled rule and a changed address at send time", async () => {
    const userId = await seedUser();
    await seedQueued(userId, "connector_needs_reauth", "Muted", {
      urgent: true,
      enabled: false,
    });
    await seedQueued(userId, "connector_needs_reauth", "Moved", {
      urgent: true,
      channelEmail: "new@notify-tests.dev",
      queuedTo: "old@notify-tests.dev",
    });

    const stats = await runNotifyTick();

    expect(stats.urgentEmails).toBe(1);
    const mail = sendEmail.mock.calls[0][0] as { to: string; subject: string };
    expect(mail.to).toBe("new@notify-tests.dev");
    expect(mail.subject).toBe("Moved");
  });

  it("sends one email per recipient per tick, however many alerts", async () => {
    const userId = await seedUser();
    await seedNeedsReauth(userId);
    await seedNeedsReauth(userId);
    await seedNeedsReauth(userId);

    const stats = await runNotifyTick();

    expect(stats.urgentEmails).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = sendEmail.mock.calls[0][0] as {
      subject: string;
      html: string;
    };
    expect(mail.subject).toBe("3 urgent alerts");
    expect(mail.html).toContain("Reconnect a connector");
  });

  it("names the alert when there is only one", async () => {
    const userId = await seedUser();
    await seedNeedsReauth(userId);

    await runNotifyTick();

    const mail = sendEmail.mock.calls[0][0] as { subject: string };
    expect(mail.subject).toBe("A storage connector needs reconnecting");
  });

  it("keeps different recipients' alerts in different emails", async () => {
    const a = await seedUser();
    const b = await seedUser();
    await seedNeedsReauth(a);
    await seedNeedsReauth(b);

    await runNotifyTick();

    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("retries an urgent email that failed to send, without double-sending", async () => {
    const userId = await seedUser();
    await seedNeedsReauth(userId);
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));

    const first = await runNotifyTick();
    const second = await runNotifyTick();
    const third = await runNotifyTick();

    expect(first.urgentEmails).toBe(0);
    expect(second.urgentEmails).toBe(1);
    expect(third.urgentEmails).toBe(0);
  });
});

describe("reserved domains", () => {
  it("queues and sends nothing for an address on a reserved domain", async () => {
    const userId = await seedUser({
      email: `${randomUUID()}@mail.example.test`,
    });
    await seedNeedsReauth(userId);

    const stats = await runNotifyTick();

    expect(stats.connectorNeedsReauth).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
    const queued = await db
      .select()
      .from(notificationQueue)
      .where(eq(notificationQueue.userId, userId));
    expect(queued).toHaveLength(0);
  });
});

describe("the daily summary", () => {
  async function largeSpend(userId: string, amount = 12_000_00) {
    const accountId = newFinanceAccountId();
    await db.insert(financeAccounts).values({
      id: accountId,
      userId,
      type: "cash",
      name: "Wallet",
    });
    await db.insert(financeTransactions).values({
      id: newFinanceTransactionId(),
      userId,
      accountId,
      direction: "debit",
      amount,
      occurredAt: new Date(),
      description: "New phone",
    });
  }

  it("is sent once, on the first tick at or after the person's time", async () => {
    const userId = await seedUser({ summaryTime: "20:00" });
    await seedQueued(userId, "finance_large_spend", "Large spend: ₹12,000");
    await seedQueued(userId, "finance_fee", "A charge of ₹590");

    expect((await runNotifyTick(at("19:59"))).summaries).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();

    expect((await runNotifyTick(at("20:00"))).summaries).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = sendEmail.mock.calls[0][0] as {
      subject: string;
      html: string;
    };
    expect(mail.subject).toMatch(
      /^Your Finance summary · .*: 1 large spends?, 1 fees?$/,
    );
    expect(mail.html).toContain("Large spends");
    expect(mail.html).toContain("Fees");

    // Nothing more that day, even when more is queued.
    await seedQueued(userId, "finance_budget", "Food is over budget");
    expect((await runNotifyTick(at("21:30"))).summaries).toBe(0);
    // The next day it goes with what came since.
    expect((await runNotifyTick(at("20:05", 1))).summaries).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("is not sent when nothing is waiting, and does not use up the day", async () => {
    const userId = await seedUser({ summaryTime: "20:00" });

    expect((await runNotifyTick(at("20:30"))).summaries).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();

    await seedQueued(userId, "finance_large_spend", "Large spend");
    expect((await runNotifyTick(at("21:00"))).summaries).toBe(1);
  });

  it("follows the person's own time", async () => {
    const early = await seedUser({ summaryTime: "07:30" });
    const late = await seedUser({ summaryTime: "22:00" });
    await seedQueued(early, "finance_fee", "A charge");
    await seedQueued(late, "finance_fee", "A charge");

    const stats = await runNotifyTick(at("08:00"));

    expect(stats.summaries).toBe(1);
  });

  it("goes to each rule's own address, one email per recipient", async () => {
    const userId = await seedUser({ summaryTime: "20:00" });
    await seedQueued(userId, "finance_fee", "A charge");
    await seedQueued(userId, "finance_large_spend", "Large spend", {
      channelEmail: "partner@notify-tests.dev",
    });

    expect((await runNotifyTick(at("20:30"))).summaries).toBe(2);

    const mails = sendEmail.mock.calls.map(
      (c) => c[0] as { to: string; html: string },
    );
    expect(mails).toHaveLength(2);
    const partner = mails.find((m) => m.to === "partner@notify-tests.dev");
    expect(partner?.html).toContain("Large spend");
    expect(partner?.html).not.toContain("A charge");
    const own = mails.find((m) => m.to !== "partner@notify-tests.dev");
    expect(own?.html).toContain("A charge");
    expect(own?.html).not.toContain("Large spend");
  });

  it("drops an alert whose rule was switched off after it was queued", async () => {
    const userId = await seedUser({ summaryTime: "20:00" });
    await seedQueued(userId, "finance_fee", "Muted charge", { enabled: false });
    await seedQueued(userId, "finance_large_spend", "Large spend");

    expect((await runNotifyTick(at("20:30"))).summaries).toBe(1);

    const mail = sendEmail.mock.calls[0][0] as { html: string };
    expect(mail.html).toContain("Large spend");
    expect(mail.html).not.toContain("Muted charge");
  });

  it("uses the rule's address as it is now, and never a reserved one", async () => {
    const userId = await seedUser({ summaryTime: "20:00" });
    await seedQueued(userId, "finance_fee", "Moved", {
      channelEmail: "new@notify-tests.dev",
      queuedTo: "old@notify-tests.dev",
    });
    await seedQueued(userId, "finance_large_spend", "Bounced", {
      channelEmail: "x@mail.example.test",
      queuedTo: "x@notify-tests.dev",
    });

    await runNotifyTick(at("20:30"));

    const sent = sendEmail.mock.calls.map((c) => (c[0] as { to: string }).to);
    expect(sent).toEqual(["new@notify-tests.dev"]);
  });

  it("defaults to 20:00 for someone who never set a time", async () => {
    const userId = randomUUID();
    await db.insert(user).values({
      id: userId,
      name: "Default",
      email: `${userId}@notify-tests.dev`,
    });
    await seedQueued(userId, "finance_fee", "A charge");

    expect((await runNotifyTick(at("19:00"))).summaries).toBe(0);
    expect((await runNotifyTick(at("20:00"))).summaries).toBe(1);
  });

  it("is off when the person turned it off: non-urgent alerts are not emailed or queued", async () => {
    const userId = await seedUser({
      summaryTime: "00:00",
      summaryEnabled: false,
    });
    await largeSpend(userId);

    const stats = await runNotifyTick();

    expect(stats.finance).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
    const queued = await db
      .select()
      .from(notificationQueue)
      .where(eq(notificationQueue.userId, userId));
    expect(queued).toHaveLength(0);
  });

  it("drops alerts already waiting when the summary is turned off", async () => {
    const userId = await seedUser({ summaryTime: "20:00" });
    await seedQueued(userId, "finance_fee", "A charge");
    await db
      .update(financePreferences)
      .set({ summaryEnabled: false })
      .where(eq(financePreferences.userId, userId));

    expect((await runNotifyTick(at("21:00"))).summaries).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("does not queue the same alert again after its summary went out", async () => {
    const userId = await seedUser({ summaryTime: "00:00" });
    await largeSpend(userId);

    const first = await runNotifyTick();
    expect(first.finance).toBe(1);
    expect(first.summaries).toBe(1);

    const second = await runNotifyTick();
    expect(second.finance).toBe(0);
    expect(second.summaries).toBe(0);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("queues nothing while the site-wide switch is off", async () => {
    const userId = await seedUser({ summaryTime: "00:00" });
    await largeSpend(userId);
    await setNotificationSettings({ emailEnabled: false }, userId);
    try {
      const stats = await runNotifyTick();
      expect(stats.finance).toBe(0);
      expect(stats.summaries).toBe(0);
    } finally {
      await setNotificationSettings({ emailEnabled: true }, userId);
    }
    const queued = await db
      .select()
      .from(notificationQueue)
      .where(eq(notificationQueue.userId, userId));
    expect(queued).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
