import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BreadcrumbLeaf } from "@/components/app-shell/breadcrumbs";
import { openPrefill } from "@/lib/finance/mail-discovery-store";
import { listMailQueries } from "@/lib/finance/mail-queries";
import { getAiConfig } from "@/lib/settings/store";
import { MailRuleEditor } from "../../../_components/mail-rule-editor";
import { loadMailboxes, requireMailOwner } from "../../data";

export const metadata: Metadata = { title: "Mail rule" };

export const dynamic = "force-dynamic";

/** One rule, or a new one at `/rules/new`: blank, or as guided setup filled it. */
export default async function FinanceMailRulePage({
  params,
  searchParams,
}: PageProps<"/app/finance/automation/rules/[ruleId]">) {
  const ownerId = await requireMailOwner();
  const [{ ruleId }, { prefill: token }] = await Promise.all([
    params,
    searchParams,
  ]);
  const [{ mailboxes }, rules, ai] = await Promise.all([
    loadMailboxes(ownerId),
    listMailQueries(ownerId),
    getAiConfig(),
  ]);
  const found = rules.find((r) => r.id === ruleId);
  // Deleting a rule re-renders this page, so a missing one leads to the list.
  if (!found && ruleId !== "new") redirect("/app/finance/automation/rules");

  const prefill = found ? null : openPrefill(ownerId, "alerts", token);

  return (
    <>
      <BreadcrumbLeaf label={found?.name ?? "New rule"} />
      <MailRuleEditor
        // Another suggestion is another new rule, not an edit of this one.
        key={prefill ? String(token) : ruleId}
        prefill={prefill}
        rule={
          found
            ? {
                id: found.id,
                name: found.name,
                conditions: found.conditions,
                gmailQuery: found.gmailQuery,
                autoImport: found.autoImport,
                autoConfirm: found.autoConfirm,
              }
            : null
        }
        mailboxes={mailboxes}
        aiReady={Boolean(ai?.models.text)}
      />
    </>
  );
}
