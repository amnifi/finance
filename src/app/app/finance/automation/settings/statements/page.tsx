import Link from "next/link";
import { financeDayKey } from "@/lib/finance/model";
import { listStatements } from "@/lib/finance/statement-queries";
import { MailHeader } from "../../../_components/mail-tabs";
import { DeleteAllStatements } from "../../../_components/statement-delete";
import { StatementSources } from "../../../_components/statement-sources";
import { loadStatementSources, requireMailOwner } from "../../data";
export const metadata = { title: "Statement rules" };
export default async function StatementSettings({
  searchParams,
}: PageProps<"/app/finance/automation/settings/statements">) {
  const owner = await requireMailOwner();
  const [sources, { statements, total }, query] = await Promise.all([
    loadStatementSources(owner),
    listStatements(owner, { limit: 10, offset: 0 }),
    searchParams,
  ]);
  return (
    <div className="space-y-5">
      <MailHeader />
      <StatementSources
        sources={sources}
        today={financeDayKey(new Date())}
        statements={statements.map(({ id, status, mailboxRemoved }) => ({
          id,
          status,
          mailboxRemoved,
        }))}
        checking={query.checking === "1"}
      />
      <Link
        className="inline-flex min-h-11 items-center text-sm font-semibold text-accent-foreground"
        href="/app/finance/automation/statements"
      >
        View statement results →
      </Link>
      {total > 0 ? (
        <div className="flex justify-end border-t pt-2">
          <DeleteAllStatements total={total} />
        </div>
      ) : null}
    </div>
  );
}
