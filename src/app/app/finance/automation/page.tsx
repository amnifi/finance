import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { InlineAlert } from "@/components/ui/inline-alert";
import { automationSummary } from "@/lib/finance/automation";
import { DashboardLauncher } from "../_components/dashboard-launcher";
import { MailOverview } from "../_components/mail-overview";
import { MailHeader } from "../_components/mail-tabs";
import { StatementCoverage } from "../_components/statement-coverage";
import { loadMailboxes, loadMailRuns, requireMailOwner } from "./data";

export const metadata: Metadata = {
  title: "Automation",
  description:
    "Review Gmail imports and verify your transactions against bank statements.",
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
}: PageProps<"/app/finance/automation">) {
  const ownerId = await requireMailOwner();
  const params = await searchParams;
  // The address of a rule before each had its own page.
  if (params.view === "search") {
    redirect(
      typeof params.rule === "string"
        ? `/app/finance/automation/rules/${encodeURIComponent(params.rule)}`
        : "/app/finance/automation/rules/new",
    );
  }
  const [{ mailboxes, lastChecked }, { imports, statements }, runs] =
    await Promise.all([
      loadMailboxes(ownerId),
      automationSummary(ownerId),
      loadMailRuns(ownerId, 1),
    ]);
  const errorCode =
    typeof params.mail_error === "string" ? params.mail_error : null;
  const added = mailboxes.find((m) => m.id === params.mail_added);

  return (
    <div className="space-y-5">
      <MailHeader />
      <DashboardLauncher
        title="Bank alert automation"
        panels={["Automation"]}
      />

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
        rulesOn={imports.activeRules}
        rulesTotal={imports.rules}
        imported={imports.automaticallyImportedLast30Days}
        failedCount={imports.failed}
        sourceCount={statements.rules}
        sourcesOn={statements.activeRules}
        statements={statements}
        lastChecked={lastChecked}
        latest={runs[0] ?? null}
        reviewCount={imports.review}
        coverage={
          statements.rules ? (
            <StatementCoverage ownerId={ownerId} compact />
          ) : null
        }
      />
    </div>
  );
}
