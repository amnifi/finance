import {
  ConnectGmailButton,
  MailAccounts,
} from "../../../_components/mail-accounts";
import { MailHeader } from "../../../_components/mail-tabs";
import { loadMailboxes, requireMailOwner } from "../../data";
export const metadata = { title: "Gmail connections" };
export default async function GmailSettings() {
  const { mailboxes } = await loadMailboxes(await requireMailOwner());
  return (
    <div className="space-y-5">
      <MailHeader />
      <h2 className="text-xl font-semibold">Gmail connections</h2>
      <p className="text-sm text-muted-foreground">
        Rules apply to every connected inbox. Finance can read your email but
        cannot send, change or delete it. This access is separate from Google
        sign-in.
      </p>
      {mailboxes.length ? (
        <MailAccounts mailboxes={mailboxes} />
      ) : (
        <ConnectGmailButton label="Connect Gmail" />
      )}
    </div>
  );
}
