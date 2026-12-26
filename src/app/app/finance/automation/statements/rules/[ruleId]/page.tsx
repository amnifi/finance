import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BreadcrumbLeaf } from "@/components/app-shell/breadcrumbs";
import { openPrefill } from "@/lib/finance/mail-discovery-store";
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

/** One statement rule, or a new one: blank, or as guided setup filled it. */
export default async function FinanceStatementRulePage({
  params,
  searchParams,
}: PageProps<"/app/finance/automation/statements/rules/[ruleId]">) {
  const ownerId = await requireMailOwner();
  const [{ ruleId }, { prefill: token }] = await Promise.all([
    params,
    searchParams,
  ]);
  const [{ mailboxes }, rules, secrets, accounts, ai] = await Promise.all([
    loadMailboxes(ownerId),
    listStatementSources(ownerId),
    loadSecrets(ownerId),
    loadStatementAccounts(ownerId),
    getAiConfig(),
  ]);
  const found = rules.find((rule) => rule.id === ruleId);
  if (!found && ruleId !== "new")
    redirect("/app/finance/automation/statements");

  const prefill = found ? null : openPrefill(ownerId, "statements", token);
  // The account may have been removed since the suggestion was made.
  const known = accounts.some((a) => a.id === prefill?.accountId);

  return (
    <>
      <BreadcrumbLeaf label={found?.name ?? "New statement rule"} />
      <StatementRuleEditor
        // Another suggestion is another new rule, not an edit of this one.
        key={prefill ? String(token) : ruleId}
        prefill={prefill && (known ? prefill : { ...prefill, accountId: null })}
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
