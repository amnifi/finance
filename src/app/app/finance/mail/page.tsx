import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/brand/primitives";
import { InlineAlert } from "@/components/ui/inline-alert";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { listMailQueries } from "@/lib/finance/mail-queries";
import {
  listMailSyncRuns,
  mailAutomationStatus,
  mailSyncSummary,
} from "@/lib/finance/mail-sync-log";
import { listMailboxes } from "@/lib/finance/mailboxes";
import { FINANCE_TIME_ZONE, financeDayKey } from "@/lib/finance/model";
import { countNeedsReview } from "@/lib/finance/queries";
import { getAiConfig } from "@/lib/settings/store";
import { MailView } from "../_components/mail-view";

export const metadata: Metadata = {
  title: "Mail",
  description:
    "Connect Gmail mailboxes and build searches over them with AND and OR conditions.",
};

export const dynamic = "force-dynamic";

const ERROR_MESSAGES: Record<string, string> = {
  denied: "Google sign-in was cancelled.",
  invalid_state: "That attempt expired. Try adding the mailbox again.",
  token_exchange_failed: "Google could not be reached. Try again.",
  insufficient_grant:
    "Gmail access wasn't granted. Add the mailbox again and approve reading mail.",
  userinfo_failed: "Could not read which Google account was connected.",
  forbidden: "You don't have permission to add a mailbox to this account.",
};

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

export default async function FinanceMailPage({
  searchParams,
}: PageProps<"/app/finance/mail">) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const [mailboxes, savedQueries, params, ai, status, summary, runs, review] =
    await Promise.all([
      listMailboxes(ownerId),
      listMailQueries(ownerId),
      searchParams,
      getAiConfig(),
      mailAutomationStatus(ownerId),
      mailSyncSummary(ownerId),
      listMailSyncRuns(ownerId, { limit: 50 }),
      countNeedsReview(ownerId),
    ]);
  const errorCode =
    typeof params.mail_error === "string" ? params.mail_error : null;
  const added =
    typeof params.mail_added === "string" ? params.mail_added : null;
  const now = new Date();
  const heartbeat = new Map(status.map((s) => [s.id, s]));

  return (
    <div className="space-y-6">
      <PageHeader title="Mail" />

      {errorCode ? (
        <InlineAlert tone="error">
          {ERROR_MESSAGES[errorCode] ??
            `Google returned an error (${errorCode}).`}
        </InlineAlert>
      ) : null}

      <MailView
        mailboxes={mailboxes.map((m) => {
          const beat = heartbeat.get(m.id);
          return {
            id: m.id,
            email: m.email,
            status: m.status,
            lastError: m.lastError,
            pushing: Boolean(beat?.watchExpiresAt && beat.watchExpiresAt > now),
            lastChecked: beat?.lastCheckedAt
              ? when(beat.lastCheckedAt, now)
              : null,
          };
        })}
        savedQueries={savedQueries.map((q) => ({
          id: q.id,
          name: q.name,
          conditions: q.conditions,
          gmailQuery: q.gmailQuery,
          autoImport: q.autoImport,
          autoConfirm: q.autoConfirm,
        }))}
        initialMailboxId={added}
        reviewCount={review}
        runs={runs.map((r) => ({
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
        }))}
        aiReady={Boolean(ai?.models.text)}
        summary={{
          imported: summary.imported,
          confirmed: summary.confirmed,
          failed: summary.failed,
          troubled: summary.troubled,
          lastRun: summary.lastRunAt ? when(summary.lastRunAt, now) : null,
        }}
      />
    </div>
  );
}
