import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BreadcrumbLeaf } from "@/components/app-shell/breadcrumbs";
import { listStatementSources } from "@/lib/finance/statement-queries";
import { getAiConfig } from "@/lib/settings/store";
import { StatementRuleEditor } from "../../../../_components/statement-rule-editor";
import {
  loadMailboxes,
  loadSecrets,
  loadStatementAccounts,
  requireMailOwner,
} from "../../../data";

export const metadata: Metadata = { title: "Statement rule" };

export const dynamic = "force-dynamic";

/** One statement rule, or a blank one at `/statements/rules/new`. */
export default async function FinanceStatementRulePage({
  params,
}: PageProps<"/app/finance/mail/statements/rules/[ruleId]">) {
  const ownerId = await requireMailOwner();
  const { ruleId } = await params;
  const [{ mailboxes }, rules, secrets, accounts, ai] = await Promise.all([
    loadMailboxes(ownerId),
    listStatementSources(ownerId),
    loadSecrets(ownerId),
    loadStatementAccounts(ownerId),
    getAiConfig(),
  ]);
  const found = rules.find((rule) => rule.id === ruleId);
  if (!found && ruleId !== "new") redirect("/app/finance/mail/statements");

  return (
    <>
      <BreadcrumbLeaf label={found?.name ?? "New statement rule"} />
      <StatementRuleEditor
        key={ruleId}
        rule={
          found
            ? {
                id: found.id,
                name: found.name,
                conditions: found.conditions,
                accountId: found.accountId,
                secretId: found.secretId,
                enabled: found.enabled,
              }
            : null
        }
        mailboxes={mailboxes}
        accounts={accounts}
        secrets={secrets.map(({ id, name }) => ({ id, name }))}
        aiReady={Boolean(ai?.models.text)}
      />
    </>
  );
}
