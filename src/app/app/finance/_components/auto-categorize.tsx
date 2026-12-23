"use client";

import { EyeOff, LoaderCircle, Sparkles, Tags } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTransition } from "react";
import { Callout } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { autoCategorize, dismissUncategorised } from "../insight-actions";

/**
 * The nudge above the transactions list while some have no category: the
 * budget and insights can only count what is filed. One tap files what the
 * owner's rules and history already know; the AI model, when one is set up,
 * takes a guess at the rest. Ignoring sets the current ones aside, so the
 * nudge comes back only for transactions added after.
 */
export function AutoCategorizeBar({
  count,
  aiReady,
  reviewHref,
}: {
  count: number;
  aiReady: boolean;
  reviewHref: Route;
}) {
  const [pending, startTransition] = useTransition();

  function run(useAi: boolean) {
    startTransition(async () => {
      const result = await autoCategorize(useAi);
      if (!result.ok) {
        toast.add({ type: "error", title: result.error });
        return;
      }
      const { filed, bySimilar, byAi, left, aiError } = result.data;
      const how = [
        bySimilar > 0 && `${bySimilar} like similar ones`,
        byAi > 0 && `${byAi} by AI`,
      ].filter(Boolean);
      toast.add({
        type: filed > 0 ? "success" : "warning",
        title:
          filed > 0
            ? `Filed ${filed} ${filed === 1 ? "transaction" : "transactions"}${how.length > 0 ? `, ${how.join(", ")}` : ""}`
            : "Nothing could be filed automatically",
        description:
          aiError ??
          (left > 0
            ? `${left} still need a category. File one per merchant and the rest follow.`
            : undefined),
      });
    });
  }

  function ignore() {
    startTransition(async () => {
      const result = await dismissUncategorised();
      if (!result.ok) {
        toast.add({ type: "error", title: result.error });
        return;
      }
      toast.add({
        type: "success",
        title: "Ignored for now",
        description:
          "These stay uncategorised. New ones without a category bring this back.",
      });
    });
  }

  return (
    <Callout
      icon={Tags}
      tone="info"
      title={`${count} ${count === 1 ? "transaction has" : "transactions have"} no category`}
      description="Budgets and insights can’t count them until they’re filed."
      actions={
        <>
          <Link
            href={reviewHref}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            Show them
          </Link>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={ignore}
          >
            <EyeOff />
            Ignore
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => run(false)}
          >
            {pending ? <LoaderCircle className="animate-spin" /> : <Tags />}
            Auto-categorise
          </Button>
          {aiReady ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => run(true)}
            >
              <Sparkles />
              With AI
            </Button>
          ) : null}
        </>
      }
    />
  );
}
