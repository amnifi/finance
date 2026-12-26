"use client";

import { MailWarning } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { dismissFailedMail, retryFailedMail } from "../automation/actions";
import { NeedRow } from "./mail-need-row";

/** Rows shown before "Show more", so a bad day doesn't bury the page. */
const SHOWN = 5;

export type FailedMailItem = {
  id: string;
  from: string | null;
  subject: string | null;
  /** Formatted on the server, in the finance zone. */
  received: string;
  error: string | null;
  /** False once its Gmail account is removed. */
  canRetry: boolean;
};

/** List items for a surrounding `<ul>`: one per email that failed. */
export function FailedMailRows({ emails }: { emails: FailedMailItem[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? emails : emails.slice(0, SHOWN);
  return (
    <>
      {shown.map((email) => (
        <FailedMailRow key={email.id} email={email} />
      ))}
      {shown.length < emails.length ? (
        <li className="px-4 py-2">
          <Button
            variant="ghost"
            className="h-auto min-h-11 max-w-full px-2 py-2 text-left text-xs whitespace-normal text-accent-foreground hover:bg-accent hover:text-accent-foreground"
            onClick={() => setAll(true)}
          >
            Show {emails.length - shown.length} more that couldn’t be imported
          </Button>
        </li>
      ) : null}
    </>
  );
}

function FailedMailRow({ email }: { email: FailedMailItem }) {
  const [retrying, startRetry] = useTransition();
  const [dismissing, startDismiss] = useTransition();
  const name = email.subject || "Email with no subject";

  function retry() {
    startRetry(async () => {
      const response = await retryFailedMail(email.id);
      if (!response.ok) {
        toast.add({ type: "error", title: response.error });
        return;
      }
      const { status, reason } = response.data;
      toast.add(
        status === "imported"
          ? { type: "success", title: "Email imported" }
          : status === "skipped"
            ? {
                type: "success",
                title: "Nothing to import from this email",
                description: reason ?? undefined,
              }
            : {
                type: "error",
                title: "Still couldn’t import it",
                description: reason ?? undefined,
              },
      );
    });
  }

  function dismiss() {
    startDismiss(async () => {
      const response = await dismissFailedMail({ ids: [email.id] });
      if (!response.ok) {
        toast.add({ type: "error", title: response.error });
        return;
      }
      const toastId: string = toast.add({
        type: "success",
        title: "Email dismissed",
        actionProps: {
          children: "Undo",
          onClick: async () => {
            toast.close(toastId);
            const undone = await dismissFailedMail({
              ids: [email.id],
              restore: true,
            });
            if (!undone.ok) toast.add({ type: "error", title: undone.error });
          },
        },
      });
    });
  }

  return (
    <NeedRow
      tone="amber"
      icon={MailWarning}
      text={`Couldn’t import “${name}”`}
      detail={[
        email.error ?? "No reason was recorded.",
        [email.from, email.received].filter(Boolean).join(", "),
      ].join(" ")}
      action={
        <div className="flex flex-wrap gap-2">
          {email.canRetry ? (
            <Button
              variant="outline"
              size="sm"
              className="min-h-11"
              aria-label={
                retrying ? undefined : `Try importing “${name}” again`
              }
              loading={retrying}
              disabled={dismissing}
              onClick={retry}
            >
              {retrying ? "Trying…" : "Try again"}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11"
            aria-label={dismissing ? undefined : `Dismiss “${name}”`}
            loading={dismissing}
            disabled={retrying}
            onClick={dismiss}
          >
            {dismissing ? "Dismissing…" : "Dismiss"}
          </Button>
        </div>
      }
    />
  );
}
