"use client";

import { Mail, MailPlus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { removeMailbox } from "../automation/actions";
import { when } from "./mail-activity";

const CONNECT_HREF = "/api/integrations/google/connect?for=finance-mail";

export type MailboxOption = {
  id: string;
  email: string;
  status: string;
  lastError: string | null;
  /** Gmail push is live, so new mail is read within a minute. */
  pushing: boolean;
  /** ISO time of the last check that got through, found anything or not. */
  lastCheckedAt: string | null;
};

/** A full-page link, not a client navigation: it ends on Google's consent screen. */
export function ConnectGmailButton({
  label = "Add account",
  variant = "default",
  className,
}: {
  label?: string;
  variant?: "default" | "outline" | "destructive";
  className?: string;
}) {
  return (
    <a
      href={CONNECT_HREF}
      className={cn(buttonVariants({ variant }), "min-h-11 gap-1.5", className)}
    >
      <MailPlus className="size-4" />
      {label}
    </a>
  );
}

/** The Gmail accounts bank emails are read from: state, remove, add. */
export function MailAccounts({ mailboxes }: { mailboxes: MailboxOption[] }) {
  const [managing, setManaging] = useState(false);
  const accountsId = useId();

  return (
    <section aria-labelledby="mail-accounts">
      <div className="flex items-center justify-between gap-2">
        <h2
          id="mail-accounts"
          className="text-base font-semibold tracking-tight"
        >
          Connected accounts
        </h2>
        <Button
          variant="ghost"
          size="lg"
          aria-expanded={managing}
          aria-controls={accountsId}
          className="px-2 text-xs text-accent-foreground hover:bg-accent hover:text-accent-foreground"
          onClick={() => setManaging(!managing)}
        >
          {managing ? "Done" : "Manage"}
        </Button>
      </div>
      <div id={accountsId} className="surface rounded-2xl">
        <ul className="divide-y divide-border/70">
          {mailboxes.map((m) => (
            <AccountRow key={m.id} mailbox={m} managing={managing} />
          ))}
        </ul>
        {managing ? (
          <div className="flex flex-col items-start gap-2 border-t border-border/70 px-3 py-3 md:flex-row md:items-center md:gap-3 md:px-4">
            <ConnectGmailButton variant="outline" />
            <p className="text-xs text-muted-foreground text-pretty">
              Finance can only read mail. It can’t send, change or delete any.
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function AccountRow({
  mailbox,
  managing,
}: {
  mailbox: MailboxOption;
  managing: boolean;
}) {
  const active = mailbox.status === "active";
  const cadence = mailbox.pushing
    ? "New emails are read within a minute"
    : "New emails are read every 15 minutes";

  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-3.5 md:flex-nowrap md:gap-x-3.5 md:px-4 md:py-4">
      <IconTile
        icon={Mail}
        tone={active ? "emerald" : "rose"}
        className="md:size-10"
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-sm font-semibold wrap-anywhere">{mailbox.email}</p>
        <p className="text-xs text-muted-foreground text-pretty">
          Gmail ·{" "}
          {active && mailbox.lastCheckedAt ? (
            <>
              Checked{" "}
              <time dateTime={mailbox.lastCheckedAt} suppressHydrationWarning>
                {when(mailbox.lastCheckedAt)}
              </time>
            </>
          ) : active ? (
            "Not checked yet"
          ) : (
            "Google no longer lets Finance read this account"
          )}
        </p>
        {active ? (
          <p className="text-xs text-muted-foreground text-pretty">{cadence}</p>
        ) : null}
      </div>
      <StatusPill
        dot
        tone={active ? "emerald" : "rose"}
        className="border-transparent"
      >
        {active ? "Connected" : "Disconnected"}
      </StatusPill>
      {!active ? (
        <ConnectGmailButton label="Reconnect" variant="outline" />
      ) : null}
      {managing ? (
        <div className="flex w-full justify-end md:w-auto">
          <ConfirmDialog
            trigger={
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label={`Remove ${mailbox.email}`}
                className="shrink-0 text-muted-foreground"
              >
                <Trash2 />
              </Button>
            }
            tone="destructive"
            title={
              <span className="wrap-anywhere">Remove {mailbox.email}?</span>
            }
            description={`Finance stops reading this Gmail account, and its access is revoked at Google. Your emails and the transactions already imported stay.`}
            confirmLabel="Remove account"
            successMessage="Gmail account removed"
            action={() => removeMailbox(mailbox.id)}
          />
        </div>
      ) : null}
    </li>
  );
}
