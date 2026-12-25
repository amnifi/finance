import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { accountChoices } from "@/lib/finance/batch";
import { listFailedMail } from "@/lib/finance/mail-queries";
import {
  listMailSyncRuns,
  mailAutomationStatus,
  SYNC_RUNS_MAX,
} from "@/lib/finance/mail-sync-log";
import { listMailboxes } from "@/lib/finance/mailboxes";
import { FINANCE_TIME_ZONE, financeDayKey } from "@/lib/finance/model";
import { loadFinance } from "@/lib/finance/queries";
import { listSecrets } from "@/lib/finance/secrets";
import { listStatementSources } from "@/lib/finance/statement-queries";
import type { AccountChoice } from "../_components/account-select";
import type { MailboxOption } from "../_components/mail-accounts";
import type { FailedMailItem } from "../_components/mail-failed";
import type { SecretRow } from "../_components/secrets-list";
import type { StatementSourceRow } from "../_components/statement-sources";
import type { MailActivityRun } from "./actions";

/** What the Mail pages share: who is asking, their accounts and the log. */

const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: FINANCE_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});
const dateTimeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: FINANCE_TIME_ZONE,
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

/** Formatted here, in the finance zone, so server and client agree. */
function when(date: Date, now: Date): string {
  return financeDayKey(date) === financeDayKey(now)
    ? `today, ${timeFormat.format(date)}`
    : dateTimeFormat.format(date);
}

/** The signed-in owner's id; anyone else is sent away. */
export async function requireMailOwner(): Promise<string> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  return session.user.id;
}

export async function loadMailboxes(
  ownerId: string,
): Promise<{ mailboxes: MailboxOption[]; lastChecked: string | null }> {
  const [rows, status] = await Promise.all([
    listMailboxes(ownerId),
    mailAutomationStatus(ownerId),
  ]);
  const now = new Date();
  const heartbeat = new Map(status.map((s) => [s.id, s]));
  let newest: Date | null = null;
  for (const { lastCheckedAt } of status) {
    if (lastCheckedAt && (!newest || lastCheckedAt > newest)) {
      newest = lastCheckedAt;
    }
  }
  return {
    mailboxes: rows.map((m) => {
      const beat = heartbeat.get(m.id);
      return {
        id: m.id,
        email: m.email,
        status: m.status,
        lastError: m.lastError,
        pushing: Boolean(beat?.watchExpiresAt && beat.watchExpiresAt > now),
        lastCheckedAt: beat?.lastCheckedAt?.toISOString() ?? null,
      };
    }),
    lastChecked: newest ? when(newest, now) : null,
  };
}

/** Emails that still need the owner, as the Overview lists them. */
export async function loadFailedMail(
  ownerId: string,
): Promise<FailedMailItem[]> {
  const now = new Date();
  return (await listFailedMail(ownerId)).map((m) => ({
    id: m.id,
    from: m.from,
    subject: m.subject,
    received: when(m.receivedAt, now),
    error: m.error,
    canRetry: m.mailboxId !== null,
  }));
}

/** The log, newest first, in the shape the client components take. */
export async function loadMailRuns(
  ownerId: string,
  limit = SYNC_RUNS_MAX,
): Promise<MailActivityRun[]> {
  const runs = await listMailSyncRuns(ownerId, { limit });
  return runs.map((r) => ({
    id: r.id,
    mailboxEmail: r.mailboxEmail,
    trigger: r.trigger,
    outcome: r.outcome,
    imported: r.imported,
    confirmed: r.confirmed,
    skipped: r.skipped,
    failed: r.failed,
    alreadyRead: r.alreadyRead,
    queries: r.queries,
    error: r.error,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt.toISOString(),
  }));
}

/** Saved secrets, by name and use. Never a value. */
export async function loadSecrets(ownerId: string): Promise<SecretRow[]> {
  const now = new Date();
  return (await listSecrets(ownerId)).map((secret) => ({
    id: secret.id,
    name: secret.name,
    lastUsed: secret.lastUsedAt ? when(secret.lastUsedAt, now) : null,
    usedBy: [...new Set(secret.usedBy.map((source) => source.sender))],
  }));
}

/** The accounts a statement can be for: bank accounts and cards in rupees. */
export async function loadStatementAccounts(
  ownerId: string,
): Promise<AccountChoice[]> {
  const { accounts, institutions } = await loadFinance(ownerId);
  return accountChoices(accounts, institutions).filter(
    (a) =>
      ["savings", "current", "credit_card"].includes(a.type) &&
      a.currency === "INR",
  );
}

/** Statement senders, with when each was last checked. */
export async function loadStatementSources(
  ownerId: string,
): Promise<StatementSourceRow[]> {
  const now = new Date();
  return (await listStatementSources(ownerId)).map(
    ({ lastCheckedAt, ...source }) => ({
      ...source,
      lastChecked: lastCheckedAt ? when(lastCheckedAt, now) : null,
    }),
  );
}
