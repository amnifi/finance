import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/brand/primitives";
import { InlineAlert } from "@/components/ui/inline-alert";
import { listMailQueries } from "@/lib/finance/mail-queries";
import { mailSyncSummary } from "@/lib/finance/mail-sync-log";
import { countNeedsReview } from "@/lib/finance/queries";
import { statementProblems } from "@/lib/finance/statement-queries";
import { MailOverview } from "../_components/mail-overview";
import { MailTabs } from "../_components/mail-tabs";
import {
  loadFailedMail,
  loadMailboxes,
  loadMailRuns,
  requireMailOwner,
} from "./data";

export const metadata: Metadata = {
  title: "Mail",
  description: "See whether bank emails are becoming transactions.",
};

export const dynamic = "force-dynamic";

const ERROR_MESSAGES: Record<string, string> = {
  denied: "Google sign-in was cancelled.",
  invalid_state: "That attempt expired. Try adding the account again.",
  token_exchange_failed: "Google could not be reached. Try again.",
  insufficient_grant:
    "Gmail access wasn't granted. Add the account again and approve reading mail.",
  userinfo_failed: "Could not read which Google account was connected.",
  forbidden: "You don't have permission to add a Gmail account here.",
};

export default async function FinanceMailPage({
  searchParams,
}: PageProps<"/app/finance/mail">) {
  const ownerId = await requireMailOwner();
  const params = await searchParams;
  // The address of a rule before each had its own page.
  if (params.view === "search") {
    redirect(
      typeof params.rule === "string"
        ? `/app/finance/mail/rules/${encodeURIComponent(params.rule)}`
        : "/app/finance/mail/rules/new",
    );
  }
  const [
    { mailboxes, lastChecked },
    rules,
    summary,
    runs,
    review,
    failedMail,
    statements,
  ] = await Promise.all([
    loadMailboxes(ownerId),
    listMailQueries(ownerId),
    mailSyncSummary(ownerId),
    loadMailRuns(ownerId, 1),
    countNeedsReview(ownerId),
    loadFailedMail(ownerId),
    statementProblems(ownerId),
  ]);
  const errorCode =
    typeof params.mail_error === "string" ? params.mail_error : null;
  const added = mailboxes.find((m) => m.id === params.mail_added);

  return (
    <div className="space-y-6">
      <PageHeader title="Mail" />
      <MailTabs />

      {errorCode ? (
        <InlineAlert tone="error">
          {ERROR_MESSAGES[errorCode] ??
            `Google returned an error (${errorCode}).`}
        </InlineAlert>
      ) : added ? (
        <InlineAlert tone="success">{added.email} is connected.</InlineAlert>
      ) : null}

      <MailOverview
        mailboxes={mailboxes}
        rulesOn={rules.filter((r) => r.autoImport).length}
        rulesTotal={rules.length}
        imported={summary.imported}
        failedMail={failedMail}
        statements={statements}
        lastChecked={lastChecked}
        latest={runs[0] ?? null}
        reviewCount={review}
      />
    </div>
  );
}
