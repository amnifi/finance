"use client";

import { ChevronDown, Sparkles } from "lucide-react";
import { startTransition as startUpdate, useState, useTransition } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { InlineAlert } from "@/components/ui/inline-alert";
import { toast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/actions";
import { formatDayWithYear } from "@/lib/finance/model";
import { attempt } from "./statement-view";

/** Pieces every section of a statement's page is made of. */

/**
 * Runs one action: a pending flag, the refusal to show, a toast when done.
 * `onSettled` runs once the page shows the result, so focus can be placed.
 */
export function useAction() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function run(
    action: () => Promise<ActionResult>,
    success: string,
    onSettled?: (ok: boolean) => void,
  ) {
    setError(null);
    startTransition(async () => {
      const result = await attempt(action);
      if (result.ok) toast.add({ type: "success", title: success });
      else setError(result.error);
      // With the refreshed page's update, so it lands in the same render.
      if (onSettled) startUpdate(() => onSettled(result.ok));
    });
  }
  return { pending, error, run };
}

export function Refusal({ error }: { error: string | null }) {
  return error ? <InlineAlert tone="error">{error}</InlineAlert> : null;
}

/** One dated amount, from the statement or from the books. */
export function Entry({
  text,
  day,
  amount,
  detail = [],
}: {
  text: string;
  day: string;
  amount: string;
  detail?: (string | false | null)[];
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
      <div className="min-w-0 flex-1 basis-24">
        <p className="text-sm font-medium wrap-anywhere">
          {text || "No description"}
        </p>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {[formatDayWithYear(day), ...detail].filter(Boolean).join(" · ")}
        </p>
      </div>
      <p className="max-w-full text-sm font-semibold wrap-anywhere tabular-nums">
        {amount}
      </p>
    </div>
  );
}

/** A section closed until asked for, with how many rows it holds. */
export function Fold({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <Collapsible className="surface overflow-hidden rounded-2xl">
      <CollapsibleTrigger className="group/fold flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm font-semibold hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none focus-visible:ring-inset">
        <span>
          {title} ({count})
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]/fold:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="divide-y divide-border/70 border-t border-border/70">
          {children}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Why the AI suggests something; its words, so shown as a suggestion. */
export function AiReason({ reason }: { reason: string }) {
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Sparkles aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        <span className="font-semibold">AI suggestion:</span> {reason}
      </span>
    </p>
  );
}
