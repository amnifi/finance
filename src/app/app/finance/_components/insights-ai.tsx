"use client";

import {
  ChevronDown,
  CircleCheck,
  Eye,
  Info,
  LoaderCircle,
  type LucideIcon,
  PiggyBank,
  RefreshCw,
  SendHorizontal,
  Sparkles,
} from "lucide-react";
import { type FormEvent, useId, useState, useTransition } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AiFindingKind, AiInsights } from "@/lib/finance/ai";
import { formatMoney } from "@/lib/finance/model";
import { cn } from "@/lib/utils";
import { askInsights, readInsights } from "../insight-actions";
import { StaggerItem, StaggerList } from "./settlement-motion";

const KIND: Record<
  AiFindingKind,
  { label: string; tone: Tone; icon: LucideIcon }
> = {
  save: { label: "Cut", tone: "emerald", icon: PiggyBank },
  watch: { label: "Watch", tone: "amber", icon: Eye },
  good: { label: "Going well", tone: "sky", icon: CircleCheck },
};

const SUGGESTIONS = [
  "Where can I save ₹5,000 this month?",
  "Why is my spending up?",
  "Which subscriptions should I drop?",
  "Am I spending too much on food?",
];

type Exchange = { question: string; answer: string };

/**
 * The AI half of the insights page: a ranked read of the figures, and a box
 * for asking about them. Both run on the server from the owner's records.
 */
export function InsightsAi({ ready }: { ready: boolean }) {
  const id = useId();
  const [reading, startReading] = useTransition();
  const [asking, startAsking] = useTransition();
  const [read, setRead] = useState<AiInsights | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [askError, setAskError] = useState<string | null>(null);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);

  function runRead() {
    setReadError(null);
    startReading(async () => {
      const result = await readInsights();
      if (result.ok) setRead(result.data);
      else setReadError(result.error);
    });
  }

  function ask(text: string) {
    const asked = text.trim();
    if (!asked || asking) return;
    setAskError(null);
    startAsking(async () => {
      const result = await askInsights(asked);
      if (result.ok) {
        setExchanges((list) =>
          [{ question: asked, answer: result.data.answer }, ...list].slice(
            0,
            4,
          ),
        );
        setQuestion("");
      } else setAskError(result.error);
    });
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    ask(question);
  }

  const potential = (read?.findings ?? []).reduce(
    (sum, f) => sum + (f.kind === "save" ? (f.monthlySaving ?? 0) : 0),
    0,
  );

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="surface overflow-hidden rounded-2xl"
    >
      <div className="space-y-4 p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <IconTile icon={Sparkles} tone="brand" size="sm" />
            <div className="min-w-0">
              <h2
                id={`${id}-title`}
                className="text-base font-bold tracking-tight text-balance"
              >
                AI read
              </h2>
              <p className="text-xs text-muted-foreground text-pretty">
                {ready
                  ? "Ranks what to cut first and answers questions from your cycle figures."
                  : "No AI model is set up. A site admin can choose one in Settings."}
              </p>
            </div>
          </div>
          {ready ? (
            <Button
              type="button"
              size="sm"
              variant={read ? "outline" : "accent"}
              className="shrink-0 gap-1.5 text-xs"
              disabled={reading}
              onClick={runRead}
            >
              {reading ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : read ? (
                <RefreshCw className="size-3.5" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              {reading ? "Reading…" : read ? "Read again" : "Read my spending"}
            </Button>
          ) : null}
        </div>

        {readError ? (
          <p
            role="alert"
            className="rounded-xl border border-destructive/25 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {readError}
          </p>
        ) : null}

        {reading && !read ? <ReadSkeleton /> : null}

        {read ? (
          <div
            className={cn(
              "space-y-3 border-t border-border/70 pt-4",
              reading && "opacity-60",
            )}
            aria-busy={reading}
          >
            {read.headline || potential > 0 ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                {read.headline ? (
                  <p className="text-sm font-semibold text-pretty">
                    {read.headline}
                  </p>
                ) : null}
                {potential > 0 ? (
                  <StatusPill tone="emerald" icon={PiggyBank}>
                    Up to {formatMoney(potential)}/mo to save
                  </StatusPill>
                ) : null}
              </div>
            ) : null}
            {read.findings.length > 0 ? (
              <StaggerList className="gap-3 md:grid-cols-2">
                {read.findings.map((f, index) => {
                  const kind = KIND[f.kind];
                  return (
                    <StaggerItem
                      key={`${f.kind}-${f.title}`}
                      index={index}
                      className="flex flex-col gap-2 rounded-xl border border-border/80 bg-muted/20 p-3.5 sm:p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <IconTile
                            icon={kind.icon}
                            tone={kind.tone}
                            size="xs"
                          />
                          <p className="min-w-0 text-sm font-semibold leading-snug text-pretty">
                            {f.title}
                          </p>
                        </div>
                        <StatusPill tone={kind.tone}>{kind.label}</StatusPill>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground text-pretty">
                        {f.detail}
                      </p>
                      {f.monthlySaving ? (
                        <p className="mt-auto pt-1 text-xs font-semibold text-success tabular-nums">
                          Frees about {formatMoney(f.monthlySaving)} a month
                        </p>
                      ) : null}
                    </StaggerItem>
                  );
                })}
              </StaggerList>
            ) : null}
            <p className="text-xs text-muted-foreground text-pretty">
              Written by an AI model from your figures. Check before acting.
            </p>
          </div>
        ) : null}

        {ready ? (
          <div className="space-y-3 border-t border-border/70 pt-4">
            <form onSubmit={onSubmit} className="flex gap-2">
              <label htmlFor={`${id}-ask`} className="sr-only">
                Ask about your spending
              </label>
              <Input
                id={`${id}-ask`}
                name="question"
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="Ask about your spending…"
                maxLength={300}
                autoComplete="off"
                disabled={asking}
                className="min-h-11 rounded-xl sm:min-h-9"
              />
              <Button
                type="submit"
                size="icon"
                className="size-11 shrink-0 sm:size-9"
                disabled={asking || !question.trim()}
                aria-label="Ask"
              >
                {asking ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <SendHorizontal className="size-4" />
                )}
              </Button>
            </form>
            {exchanges.length === 0 ? (
              <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
                <ul className="flex gap-2 sm:flex-wrap">
                  {SUGGESTIONS.map((s) => (
                    <li key={s} className="shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setQuestion(s);
                          ask(s);
                        }}
                        disabled={asking}
                        className="min-h-11 rounded-full border border-border bg-background px-3.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:border-ring hover:bg-accent/50 hover:text-foreground disabled:opacity-50 sm:min-h-8"
                      >
                        {s}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {askError ? (
              <p role="alert" className="text-sm text-destructive">
                {askError}
              </p>
            ) : null}
            {exchanges.length > 0 ? (
              <ul className="space-y-3" aria-live="polite">
                {exchanges.map((e, i) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: newest first; a repeated question is a new answer.
                    key={`${exchanges.length - i}`}
                    className="space-y-1.5"
                  >
                    <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-sm text-foreground text-pretty">
                      {e.question}
                    </p>
                    <p className="w-fit max-w-[95%] rounded-2xl rounded-bl-md bg-muted px-3.5 py-2 text-sm whitespace-pre-line text-pretty">
                      {e.answer}
                    </p>
                  </li>
                ))}
              </ul>
            ) : null}

            <details className="group pt-1">
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7 [&::-webkit-details-marker]:hidden">
                <Info aria-hidden="true" className="size-3.5 shrink-0" />
                <span>What gets sent to AI</span>
                <ChevronDown
                  aria-hidden="true"
                  className="size-3.5 transition-transform group-open:rotate-180"
                />
              </summary>
              <p className="mt-1.5 rounded-xl bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground text-pretty">
                Sent to the AI model: income and spending totals, category
                totals by cycle, repeating payments (payee, amount, how often,
                next date, and whether you chose to keep or cancel), and payee
                names with spend counts and totals. Account numbers, balances
                and single transactions are not sent.
              </p>
            </details>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ReadSkeleton() {
  return (
    <div className="space-y-3" aria-hidden="true">
      <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
      <div className="grid gap-2.5 md:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
    </div>
  );
}
