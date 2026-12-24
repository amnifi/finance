"use client";

import { MailPlus, Trash2 } from "lucide-react";
import { StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { removeMailbox } from "../mail/actions";
import { MailAvatar } from "./mail-avatar";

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
      className={cn(
        buttonVariants({ variant }),
        "gap-1.5 pointer-coarse:min-h-11",
        className,
      )}
    >
      <MailPlus className="size-4" />
      {label}
    </a>
  );
}

/** The Gmail accounts bank emails are read from: state, remove, add. */
export function MailAccounts({ mailboxes }: { mailboxes: MailboxOption[] }) {
  return (
    <section aria-labelledby="mail-accounts" className="space-y-2">
      <h2 id="mail-accounts" className="text-base font-semibold">
        Gmail accounts
      </h2>
      <div className="surface overflow-hidden rounded-2xl">
        <ul className="divide-y divide-border/70">
          {mailboxes.map((m) => (
            <AccountRow key={m.id} mailbox={m} />
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-3 border-t border-border/70 p-4">
          <ConnectGmailButton variant="outline" />
          <p className="min-w-48 flex-1 text-xs text-muted-foreground text-pretty">
            Finance can only read mail. It can’t send, change or delete any.
          </p>
        </div>
      </div>
    </section>
  );
}

function AccountRow({ mailbox }: { mailbox: MailboxOption }) {
  const active = mailbox.status === "active";
  return (
    <li className="flex min-h-14 min-w-0 items-center gap-3 px-4 py-3">
      <MailAvatar label={mailbox.email} id={mailbox.id} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="truncate text-sm font-medium">{mailbox.email}</p>
        <p className="text-xs text-muted-foreground text-pretty">
          {!active
            ? "Google no longer lets Finance read this account"
            : mailbox.pushing
              ? "New emails are read within a minute"
              : "New emails are read every 15 minutes"}
        </p>
      </div>
      <StatusPill tone={active ? "emerald" : "rose"}>
        {active ? "Connected" : "Disconnected"}
      </StatusPill>
      <ConfirmDialog
        trigger={
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Remove ${mailbox.email}`}
            className="-mr-2 shrink-0 text-muted-foreground pointer-coarse:size-11"
          >
            <Trash2 />
          </Button>
        }
        tone="destructive"
        title={<span className="wrap-anywhere">Remove {mailbox.email}?</span>}
        description={`Finance stops reading this Gmail account, and its access is revoked at Google. Your emails and the transactions already imported stay.`}
        confirmLabel="Remove account"
        successMessage="Gmail account removed"
        action={() => removeMailbox(mailbox.id)}
      />
    </li>
  );
}
