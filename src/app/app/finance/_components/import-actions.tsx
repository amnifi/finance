"use client";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { setTransactionStatus } from "../actions";
import { MailMessageSheet } from "./mail-message-sheet";
export function ImportActions({
  id,
  mailboxId,
  messageId,
  canConfirm,
}: {
  id: string;
  mailboxId?: string | null;
  messageId?: string;
  canConfirm: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <>
      {canConfirm ? (
        <Button
          className="min-h-11"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const result = await setTransactionStatus(id, "confirmed");
              toast.add(
                result.ok
                  ? { type: "success", title: "Transaction confirmed" }
                  : { type: "error", title: result.error },
              );
            })
          }
        >
          {pending ? "Confirming…" : "Confirm"}
        </Button>
      ) : null}
      {mailboxId && messageId ? (
        <>
          <Button
            variant="ghost"
            className="min-h-11"
            onClick={() => setOpen(true)}
          >
            View email
          </Button>
          {open ? (
            <MailMessageSheet
              mailboxId={mailboxId}
              messageId={messageId}
              listed={null}
              onStates={() => {}}
              onClose={() => setOpen(false)}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
