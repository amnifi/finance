import type { Metadata } from "next";
import { PageHeader } from "@/components/brand/primitives";
import { MailActivityRail } from "../../_components/mail-activity";
import { MailTabs } from "../../_components/mail-tabs";
import { loadMailRuns, requireMailOwner } from "../data";

export const metadata: Metadata = { title: "Mail history" };

export const dynamic = "force-dynamic";

export default async function FinanceMailHistoryPage({
  searchParams,
}: PageProps<"/app/finance/mail/history">) {
  const ownerId = await requireMailOwner();
  const [params, runs] = await Promise.all([
    searchParams,
    loadMailRuns(ownerId),
  ]);
  return (
    <div className="space-y-6">
      <PageHeader title="Mail history" />
      <MailTabs />
      <MailActivityRail
        runs={runs}
        initialFilter={params.show === "problems" ? "problems" : "notable"}
      />
    </div>
  );
}
