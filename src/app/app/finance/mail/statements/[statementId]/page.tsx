import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BreadcrumbLeaf } from "@/components/app-shell/breadcrumbs";
import { PageHeader } from "@/components/brand/primitives";
import {
  getStatement,
  listStatementSources,
} from "@/lib/finance/statement-queries";
import { MailTabs } from "../../../_components/mail-tabs";
import { StatementDetailView } from "../../../_components/statement-detail";
import { RefreshWhileReading } from "../../../_components/statement-list";
import { statementTitle } from "../../../_components/statement-view";
import {
  loadSecrets,
  loadStatementAccounts,
  requireMailOwner,
} from "../../data";

export const metadata: Metadata = { title: "Statement" };

export const dynamic = "force-dynamic";

export default async function FinanceMailStatementPage({
  params,
}: PageProps<"/app/finance/mail/statements/[statementId]">) {
  const ownerId = await requireMailOwner();
  const { statementId } = await params;
  const [statement, sources, secrets, accounts] = await Promise.all([
    getStatement(ownerId, statementId),
    listStatementSources(ownerId),
    loadSecrets(ownerId),
    loadStatementAccounts(ownerId),
  ]);
  if (!statement) notFound();

  return (
    <div className="space-y-6">
      <BreadcrumbLeaf label={statementTitle(statement)} />
      <PageHeader title="Statement" />
      <MailTabs />
      <StatementDetailView
        statement={statement}
        source={sources.find((s) => s.id === statement.sourceId) ?? null}
        accounts={accounts}
        secrets={secrets.map(({ id, name }) => ({ id, name }))}
      />
      <RefreshWhileReading active={statement.status === "reading"} />
    </div>
  );
}
