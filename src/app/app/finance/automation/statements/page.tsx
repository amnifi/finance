import { MailWarning } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Callout } from "@/components/brand/primitives";
import { listStatements } from "@/lib/finance/statement-queries";
import { ConnectGmailButton } from "../../_components/mail-accounts";
import { MailCheck } from "../../_components/mail-check";
import { MailHeader } from "../../_components/mail-tabs";
import { StatementCoverage } from "../../_components/statement-coverage";
import { StatementList } from "../../_components/statement-list";
import { pageNumber } from "../../_components/statement-view";
import { loadMailboxes, loadStatementSources, requireMailOwner } from "../data";

export const metadata: Metadata = { title: "Statements" };

export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;

export default async function FinanceMailStatementsPage({
  searchParams,
}: PageProps<"/app/finance/automation/statements">) {
  const ownerId = await requireMailOwner();
  const query = await searchParams;
  const page = pageNumber(query.page);
  const [sources, { statements, total, states }, { mailboxes }] =
    await Promise.all([
      loadStatementSources(ownerId),
      listStatements(ownerId, {
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      }),
      loadMailboxes(ownerId),
    ]);
  const hasGmail = mailboxes.some((m) => m.status === "active");
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (page > last) redirect(`/app/finance/automation/statements?page=${last}`);

  return (
    <div className="space-y-5">
      <MailHeader />
      {hasGmail ? null : (
        <Callout
          icon={MailWarning}
          tone="warning"
          title={
            mailboxes.length > 0 ? "Gmail is disconnected" : "No Gmail account"
          }
          description="Statements are read from your mail, so connect Gmail first."
          actions={
            <ConnectGmailButton
              label={mailboxes.length > 0 ? "Reconnect Gmail" : "Connect Gmail"}
              variant="outline"
            />
          }
        />
      )}
      {hasGmail && sources.some((s) => s.enabled) ? <MailCheck /> : null}
      <StatementList
        statements={statements}
        total={total}
        states={states}
        checking={query.checking === "1"}
        page={page}
        pageSize={PAGE_SIZE}
        hasGmail={hasGmail}
        offSources={sources.filter((s) => !s.enabled).map((s) => s.id)}
      />
      {page === 1 ? <StatementCoverage ownerId={ownerId} /> : null}
    </div>
  );
}
