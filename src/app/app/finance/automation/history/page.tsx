import type { Metadata } from "next";
import { MailActivityRail } from "../../_components/mail-activity";
import { MailHeader } from "../../_components/mail-tabs";
import { loadMailRuns, requireMailOwner } from "../data";

export const metadata: Metadata = { title: "Activity history" };

export const dynamic = "force-dynamic";

export default async function FinanceMailHistoryPage({
  searchParams,
}: PageProps<"/app/finance/automation/history">) {
  const ownerId = await requireMailOwner();
  const [params, runs] = await Promise.all([
    searchParams,
    loadMailRuns(ownerId),
  ]);
  return (
    <div className="space-y-5">
      <MailHeader />
      <h2 className="text-xl font-semibold">Import activity</h2>
      <MailActivityRail
        runs={runs}
        initialFilter={params.show === "problems" ? "problems" : "notable"}
      />
    </div>
  );
}
