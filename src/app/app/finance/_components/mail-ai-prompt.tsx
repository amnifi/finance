"use client";

import { Sparkles, X } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Textarea } from "@/components/ui/textarea";
import type { MailGroup } from "@/lib/finance/mail-query";
import { suggestMailQuery } from "../automation/actions";

const EXAMPLES = [
  "HDFC debit alerts from the last 30 days",
  "Credit card statements with a PDF attached",
  "UPI payments over email this month, not promotions",
];

/**
 * Describe the mail in words; the AI model writes the conditions into the
 * builder below, where they can be checked and edited before searching.
 * Nothing from the mailbox is sent to the model — only the description and
 * the builder's current conditions, so a follow-up can refine them.
 */
export function MailAiPrompt({
  ready,
  current,
  onQuery,
}: {
  /** Whether a site admin has set up an AI model. */
  ready: boolean;
  current: MailGroup;
  onQuery: (query: MailGroup) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [explanation, setExplanation] = useState<{
    text: string;
    /** The conditions the AI wrote, to tell when they have been edited. */
    snapshot: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();

  if (!ready) {
    return (
      <p className="flex items-center gap-2 rounded-2xl border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">
        <Sparkles className="size-3.5 shrink-0" />
        Describing emails in your own words needs an AI model. A site admin can
        choose one in Settings.
      </p>
    );
  }

  // Hand edits make the explanation describe conditions that are gone.
  const showExplanation =
    explanation && !error && JSON.stringify(current) === explanation.snapshot;

  function submit() {
    const text = prompt.trim();
    if (!text || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await suggestMailQuery({ prompt: text, current });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onQuery(result.data.query);
      setExplanation(
        result.data.explanation
          ? {
              text: result.data.explanation,
              snapshot: JSON.stringify(result.data.query),
            }
          : null,
      );
    });
  }

  return (
    <div className="space-y-2.5">
      <div className="rounded-xl border border-input bg-card shadow-xs transition-[box-shadow,border-color] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20 dark:bg-input/20">
        <div className="flex items-end gap-2 p-1.5 pl-3">
          <Sparkles
            aria-hidden="true"
            className="mb-3 size-4 shrink-0 text-primary"
          />
          <label htmlFor="mail-ai-prompt" className="sr-only">
            Describe the emails to find
          </label>
          <Textarea
            id="mail-ai-prompt"
            name="prompt"
            autoComplete="off"
            rows={1}
            maxLength={500}
            placeholder={`Try “${EXAMPLES[0]}”`}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              // Enter builds; Shift+Enter keeps a newline.
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            className="field-sizing-content max-h-40 min-h-10 resize-none border-0 bg-transparent px-0 py-2.5 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
          />
          <Button
            className="shrink-0 gap-1.5"
            loading={pending}
            disabled={!prompt.trim()}
            onClick={submit}
          >
            {pending ? null : <Sparkles className="size-3.5" />}
            <span className="hidden sm:inline">Build with AI</span>
            <span className="sm:hidden">Build</span>
          </Button>
        </div>
      </div>
      <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:flex-wrap sm:px-0">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => setPrompt(example)}
            className="min-h-8 shrink-0 rounded-full border border-border bg-muted/40 px-3 text-xs text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground pointer-coarse:min-h-11"
          >
            {example}
          </button>
        ))}
      </div>
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      <div aria-live="polite">
        {showExplanation && explanation ? (
          <div className="flex items-start gap-1.5 rounded-xl bg-muted/50 px-3 py-2 text-xs text-foreground/80">
            <Sparkles
              aria-hidden="true"
              className="mt-0.5 size-3 shrink-0 text-primary"
            />
            <p className="min-w-0 flex-1">
              <span className="font-medium text-foreground">
                Based on your request:{" "}
              </span>
              {explanation.text} Check the conditions below.
            </p>
            <button
              type="button"
              aria-label="Dismiss explanation"
              onClick={() => setExplanation(null)}
              className="-my-1.5 -mr-2 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground pointer-coarse:size-11"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          </div>
        ) : null}
        {pending ? <span className="sr-only">Building conditions…</span> : null}
      </div>
    </div>
  );
}
