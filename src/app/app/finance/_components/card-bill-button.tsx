"use client";

import { CircleCheck, LoaderCircle, Undo2 } from "lucide-react";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { setCardBillPaid } from "../actions";

/**
 * Marks a card's current bill paid without recording a payment, or takes a
 * mark back. Marking asks first, since it hides a due; undoing does not.
 */
export function CardBillPaidButton({
  cardId,
  cardName,
  amount,
  marked,
}: {
  cardId: string;
  cardName: string;
  /** What is still owed, already formatted. */
  amount: string;
  /** The bill is already marked paid by hand. */
  marked: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const size = "h-11 gap-1.5 px-3 text-xs sm:h-8";

  if (marked) {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={size}
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await setCardBillPaid(cardId, false);
            if (result.ok)
              toast.add({ type: "success", title: "Mark removed" });
            else toast.add({ type: "error", title: result.error });
          })
        }
      >
        {pending ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : (
          <Undo2 className="size-3.5" />
        )}
        Undo
      </Button>
    );
  }

  return (
    <ConfirmDialog
      title={`Mark ${cardName}’s bill paid?`}
      description={`The ${amount} still due stops counting as owed for this statement. No payment is recorded and no balance changes. Use it for a bill paid outside what is tracked here; to record a real payment, add a card bill payment instead.`}
      confirmLabel="Mark paid"
      successMessage="Bill marked paid"
      action={() => setCardBillPaid(cardId, true)}
      trigger={
        <Button type="button" size="sm" variant="outline" className={size}>
          <CircleCheck className="size-3.5" />
          Mark paid
        </Button>
      }
    />
  );
}
