import { MailWarning } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Callout, PageHeader } from "@/components/brand/primitives";
import { financeDayKey } from "@/lib/finance/model";
import {
  listStatementSources,
  listStatements,
} from "@/lib/finance/statement-queries";
import { ConnectGmailButton } from "../../_components/mail-accounts";
import { MailTabs } from "../../_components/mail-tabs";
import { StatementList } from "../../_components/statement-list";
import { StatementSources } from "../../_components/statement-sources";
import { pageNumber } from "../../_components/statement-view";
import {
  loadMailboxes,
  loadSecrets,
  loadStatementAccounts,
  requireMailOwner,
} from "../data";

export const metadata: Metadata = { title: "Statements" };

export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;

export default async function FinanceMailStatementsPage({
  searchParams,
}: PageProps<"/app/finance/mail/statements">) {
  const ownerId = await requireMailOwner();
  const page = pageNumber((await searchParams).page);
  const [sources, { statements, total }, secrets, accounts, { mailboxes }] =
    await Promise.all([
      listStatementSources(ownerId),
      listStatements(ownerId, {
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      }),
      loadSecrets(ownerId),
      loadStatementAccounts(ownerId),
      loadMailboxes(ownerId),
    ]);
  const hasGmail = mailboxes.some((m) => m.status === "active");
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (page > last) redirect(`/app/finance/mail/statements?page=${last}`);

  return (
    <div className="space-y-6">
      <PageHeader title="Statements" />
      <MailTabs />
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
      <StatementSources
        sources={sources}
        accounts={accounts}
        secrets={secrets.map(({ id, name }) => ({ id, name }))}
        today={financeDayKey(new Date())}
        statements={statements}
      />
      <StatementList
        statements={statements}
        total={total}
        page={page}
        pageSize={PAGE_SIZE}
        hasGmail={hasGmail}
        offSources={sources.filter((s) => !s.enabled).map((s) => s.id)}
      />
    </div>
  );
}
