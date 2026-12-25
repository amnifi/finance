import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/brand/primitives";
import { financeDayKey } from "@/lib/finance/model";
import {
  listStatementSources,
  listStatements,
} from "@/lib/finance/statement-queries";
import { MailTabs } from "../../_components/mail-tabs";
import {
  RefreshWhileReading,
  StatementList,
} from "../../_components/statement-list";
import { StatementSources } from "../../_components/statement-sources";
import { anyReading, pageNumber } from "../../_components/statement-view";
import { loadSecrets, loadStatementAccounts, requireMailOwner } from "../data";

export const metadata: Metadata = { title: "Statements" };

export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;

export default async function FinanceMailStatementsPage({
  searchParams,
}: PageProps<"/app/finance/mail/statements">) {
  const ownerId = await requireMailOwner();
  const page = pageNumber((await searchParams).page);
  const [sources, { statements, total }, secrets, accounts] = await Promise.all(
    [
      listStatementSources(ownerId),
      listStatements(ownerId, {
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      }),
      loadSecrets(ownerId),
      loadStatementAccounts(ownerId),
    ],
  );
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (page > last) redirect(`/app/finance/mail/statements?page=${last}`);

  return (
    <div className="space-y-6">
      <PageHeader title="Statements" />
      <MailTabs />
      <StatementSources
        sources={sources}
        accounts={accounts}
        secrets={secrets.map(({ id, name }) => ({ id, name }))}
        today={financeDayKey(new Date())}
      />
      <StatementList
        statements={statements}
        total={total}
        page={page}
        pageSize={PAGE_SIZE}
      />
      <RefreshWhileReading active={anyReading(statements)} />
    </div>
  );
}
