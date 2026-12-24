import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BreadcrumbLeaf } from "@/components/app-shell/breadcrumbs";
import { listMailQueries } from "@/lib/finance/mail-queries";
import { getAiConfig } from "@/lib/settings/store";
import { MailRuleEditor } from "../../../_components/mail-rule-editor";
import { loadMailboxes, requireMailOwner } from "../../data";

export const metadata: Metadata = { title: "Mail rule" };

export const dynamic = "force-dynamic";

/** One rule, or a blank one at `/rules/new`. */
export default async function FinanceMailRulePage({
  params,
}: PageProps<"/app/finance/mail/rules/[ruleId]">) {
  const ownerId = await requireMailOwner();
  const { ruleId } = await params;
  const [{ mailboxes }, rules, ai] = await Promise.all([
    loadMailboxes(ownerId),
    listMailQueries(ownerId),
    getAiConfig(),
  ]);
  const found = rules.find((r) => r.id === ruleId);
  // Deleting a rule re-renders this page, so a missing one leads to the list.
  if (!found && ruleId !== "new") redirect("/app/finance/mail/rules");

  return (
    <>
      <BreadcrumbLeaf label={found?.name ?? "New rule"} />
      <MailRuleEditor
        key={ruleId}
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
