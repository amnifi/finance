import {
  FileCheck2,
  History,
  Inbox,
  KeyRound,
  Mail,
  WandSparkles,
} from "lucide-react";
import { NeedRow } from "../../_components/mail-need-row";
import { MailHeader } from "../../_components/mail-tabs";
import { requireMailOwner } from "../data";

export const metadata = { title: "Automation settings" };
export default async function AutomationSettings() {
  await requireMailOwner();
  return (
    <div className="space-y-5">
      <MailHeader />
      <h2 className="text-xl font-semibold">Automation settings</h2>
      <ul className="surface divide-y rounded-2xl">
        <NeedRow
          icon={WandSparkles}
          tone="indigo"
          text="Guided setup"
          detail="Find bank emails and preview suggested rules."
          href="/app/finance/automation/setup"
          action="Start"
        />
        <NeedRow
          icon={Mail}
          tone="slate"
          text="Gmail connections"
          detail="Connect, reconnect or remove an inbox."
          href="/app/finance/automation/settings/gmail"
          action="Manage"
        />
      </ul>
      <ul className="surface divide-y rounded-2xl">
        <NeedRow
          icon={Inbox}
          tone="indigo"
          text="Transaction rules"
          detail="Choose which alerts to import and when to ask for review."
          href="/app/finance/automation/rules"
          action="Manage"
        />
        <NeedRow
          icon={FileCheck2}
          tone="emerald"
          text="Statement rules"
          detail="Choose statement emails, link accounts or import previous statements."
          href="/app/finance/automation/settings/statements"
          action="Manage"
        />
        <NeedRow
          icon={KeyRound}
          tone="slate"
          text="PDF passwords"
          detail="Save or replace a bank statement password."
          href="/app/finance/automation/secrets"
          action="Manage"
        />
      </ul>
      <ul className="surface rounded-2xl">
        <NeedRow
          icon={History}
          tone="slate"
          text="Activity history"
          detail="Inspect transaction import runs and errors from the last 30 days."
          href="/app/finance/automation/history"
          action="View"
        />
      </ul>
    </div>
  );
}
