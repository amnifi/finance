import type { Metadata } from "next";
import { accountLabel } from "@/lib/finance/batch";
import { loadRuleSenders } from "@/lib/finance/mail-discovery-store";
import { getAiConfig } from "@/lib/settings/store";
import { MailSetup } from "../../_components/mail-setup";
import { MailHeader } from "../../_components/mail-tabs";
import {
  loadMailboxes,
  loadStatementAccounts,
  requireMailOwner,
} from "../data";

export const metadata: Metadata = {
  title: "Guided setup",
  description: "Find your banks in your mail and set up rules for them.",
};

export const dynamic = "force-dynamic";

/** Guided setup. Opening it reads no mail: that waits for the owner's yes. */
export default async function FinanceMailSetupPage() {
  const ownerId = await requireMailOwner();
  const [{ mailboxes }, rules, accounts, ai] = await Promise.all([
    loadMailboxes(ownerId),
    loadRuleSenders(ownerId),
    loadStatementAccounts(ownerId),
    getAiConfig(),
  ]);
  return (
    <div className="space-y-5">
      <MailHeader />
      <MailSetup
        key={mailboxes
          .filter((m) => m.status === "active")
          .map((m) => m.id)
          .join(",")}
        mailboxes={mailboxes}
        rules={rules}
        accountNames={Object.fromEntries(
          accounts.map((account) => [account.id, accountLabel(account)]),
        )}
        aiReady={Boolean(ai?.models.text)}
      />
    </div>
  );
}
