import type { Metadata } from "next";
import { PageHeader } from "@/components/brand/primitives";
import { listMailQueries } from "@/lib/finance/mail-queries";
import { MailRulesList } from "../../_components/mail-rules-list";
import { MailTabs } from "../../_components/mail-tabs";
import { loadMailRuns, requireMailOwner } from "../data";

export const metadata: Metadata = { title: "Mail rules" };

export const dynamic = "force-dynamic";

export default async function FinanceMailRulesPage() {
  const ownerId = await requireMailOwner();
  const [rules, runs] = await Promise.all([
    listMailQueries(ownerId),
    loadMailRuns(ownerId),
  ]);
  return (
    <div className="space-y-6">
      <PageHeader title="Mail rules" />
      <MailTabs />
      <MailRulesList
        rules={rules.map(({ updatedAt: _, ...rule }) => rule)}
        runs={runs}
      />
    </div>
  );
}
