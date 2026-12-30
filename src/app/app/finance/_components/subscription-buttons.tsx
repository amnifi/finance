"use client";

import { Check, LoaderCircle, Undo2, X } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { FinanceSubscriptionDecision } from "@/lib/db/schema/finance";
import { decideSubscription } from "../insight-actions";

/** Keep or cancel a repeating payment; or undo the choice. */
export function SubscriptionButtons({
  merchantKey,
  label,
  decision,
}: {
  merchantKey: string;
  label: string;
  decision: FinanceSubscriptionDecision | null;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function decide(next: FinanceSubscriptionDecision | null) {
    setError(null);
    startTransition(async () => {
      const result = await decideSubscription({
        merchantKey,
        label,
        decision: next,
      });
      if (!result.ok) setError(result.error);
      else if (next === "cancel") {
        toast.add({
          type: "success",
          title: `Marked ${label} to cancel`,
          description:
            "Mark to cancel with the provider too. A charge after today is flagged here.",
        });
      }
    });
  }
  const control = (() => {
    if (pending) {
      return (
        <LoaderCircle
          role="status"
          aria-label="Saving…"
          className="size-4 animate-spin text-muted-foreground"
        />
      );
    }
    if (decision) {
      return (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="min-h-11 gap-1.5 text-xs"
          onClick={() => decide(null)}
        >
          <Undo2 />
          Undo
        </Button>
      );
    }
    return (
      <div className="flex gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11 gap-1 text-xs"
          onClick={() => decide("keep")}
        >
          <Check />
          Keep
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11 gap-1 text-xs text-destructive"
          onClick={() => decide("cancel")}
        >
          <X />
          Mark to cancel
        </Button>
      </div>
    );
  })();
  if (!error) return control;
  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      {control}
      <p role="alert" className="text-xs text-destructive">
        {error}
      </p>
    </div>
  );
}
