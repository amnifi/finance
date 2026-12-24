"use client";

import { ChevronDown, History } from "lucide-react";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { EmptyState } from "@/components/brand/primitives";
import { SourceStamp } from "@/components/brand/source-stamp";
import { Button, buttonVariants } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { isNotableRun, isProblemRun } from "@/lib/finance/mail-rule-mode";
import { FINANCE_TIME_ZONE, financeDayKey } from "@/lib/finance/model";
import { cn } from "@/lib/utils";
import type { MailActivityRun } from "../mail/actions";
import { REVIEW_HREF } from "./mail-results";
import { ruleHref } from "./mail-tabs";

const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: FINANCE_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});
const dateTimeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: FINANCE_TIME_ZONE,
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});
const dayFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: FINANCE_TIME_ZONE,
  day: "numeric",
  month: "short",
});

/** Today's runs by their time, older ones with their date. */
export function when(iso: string): string {
  const date = new Date(iso);
  return financeDayKey(date) === financeDayKey(new Date())
    ? `Today, ${timeFormat.format(date)}`
    : dateTimeFormat.format(date);
}

export const TRIGGER_LABEL: Record<string, string> = {
  push: "New mail",
  poll: "Scheduled check",
  setup: "Turned on",
};

export const OUTCOME: Record<
  string,
  { label: string; tone: "emerald" | "amber" | "rose" }
> = {
  ok: { label: "Done", tone: "emerald" },
  partial: { label: "Stopped early", tone: "amber" },
  failed: { label: "Failed", tone: "rose" },
};

export function counts(run: {
  imported: number;
  confirmed: number;
  skipped: number;
  failed: number;
  alreadyRead: number;
}): string {
  return [
    run.imported ? `${run.imported} imported` : "Nothing imported",
    run.confirmed ? `${run.confirmed} confirmed` : null,
    run.skipped ? `${run.skipped} skipped` : null,
    run.failed ? `${run.failed} failed` : null,
    run.alreadyRead ? `${run.alreadyRead} already seen` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export type ActivityFilter = "notable" | "problems" | "all";

const PAGE = 15;

const NODE: Record<"emerald" | "amber" | "rose", string> = {
  emerald: "border-success bg-success",
  amber: "border-warning bg-warning",
  rose: "border-destructive bg-destructive",
};

const subscribeNever = () => () => {};

/**
 * The finance-zone day keys of today and yesterday, or null until the page
 * has hydrated. "Today" depends on the clock, so the first render (server and
 * client alike) uses plain dates and the relative words arrive after mount.
 */
export function useDayKeys(): { today: string; yesterday: string } | null {
  const mounted = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  if (!mounted) return null;
  return {
    today: financeDayKey(new Date()),
    yesterday: financeDayKey(new Date(Date.now() - 86_400_000)),
  };
}

/** The first line of an error, which is the part worth showing inline. */
export function firstLine(text: string | null): string | null {
  const line = text?.split("\n").find((l) => l.trim() !== "");
  return line ? line.trim() : null;
}

/** A clock time in the finance zone. The server's ICU may spell it differently. */
export function Clock({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {timeFormat.format(new Date(iso))}
    </time>
  );
}

export function clockText(iso: string): string {
  return timeFormat.format(new Date(iso));
}

function dayLabel(
  iso: string,
  keys: { today: string; yesterday: string } | null,
): string {
  const date = new Date(iso);
  const key = financeDayKey(date);
  if (keys && key === keys.today) return "Today";
  if (keys && key === keys.yesterday) return "Yesterday";
  return dayFormat.format(date);
}

/** Runs are newest first, so consecutive ones share a day. */
function groupByDay(
  runs: MailActivityRun[],
  keys: { today: string; yesterday: string } | null,
): { key: string; label: string; runs: MailActivityRun[] }[] {
  const groups: { key: string; label: string; runs: MailActivityRun[] }[] = [];
  for (const run of runs) {
    const key = financeDayKey(new Date(run.startedAt));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.runs.push(run);
    else
      groups.push({ key, label: dayLabel(run.startedAt, keys), runs: [run] });
  }
  return groups;
}

type Entry =
  | { kind: "run"; run: MailActivityRun }
  | { kind: "batch"; runs: MailActivityRun[] };

/** A run that changed nothing: no imports, confirmations, skips or failures. */
function isIdle(run: MailActivityRun): boolean {
  return (
    run.imported === 0 &&
    run.confirmed === 0 &&
    run.skipped === 0 &&
    run.failed === 0 &&
    run.alreadyRead === 0
  );
}

function sameKind(a: MailActivityRun, b: MailActivityRun): boolean {
  return (
    isIdle(a) &&
    isIdle(b) &&
    a.trigger === b.trigger &&
    a.outcome === b.outcome &&
    a.error === b.error &&
    a.mailboxEmail === b.mailboxEmail
  );
}

/** Consecutive identical do-nothing runs become one entry. */
function collapse(runs: MailActivityRun[]): Entry[] {
  const entries: Entry[] = [];
  for (const run of runs) {
    const last = entries[entries.length - 1];
    if (last?.kind === "batch" && sameKind(last.runs[0], run)) {
      last.runs.push(run);
    } else if (last?.kind === "run" && sameKind(last.run, run)) {
      entries[entries.length - 1] = { kind: "batch", runs: [last.run, run] };
    } else {
      entries.push({ kind: "run", run });
    }
  }
  return entries;
}

/**
 * What the automation did, newest first, on a 1px rail whose nodes carry the
 * outcome: emerald done, amber stopped early, rose failed. A run opens in
 * place to show its error, the per-rule counts and a link to review what it
 * imported. Checks that changed nothing stay hidden until asked for.
 */
export function MailActivityRail({
  runs,
  initialFilter,
}: {
  runs: MailActivityRun[];
  initialFilter: ActivityFilter;
}) {
  const [filter, setFilter] = useState(initialFilter);
  const [shown, setShown] = useState(PAGE);
  const problems = runs.filter(isProblemRun);
  const notable = runs.filter(isNotableRun);
  const visible =
    filter === "problems" ? problems : filter === "notable" ? notable : runs;
  const hidden = runs.length - notable.length;
  const page = visible.slice(0, shown);
  const keys = useDayKeys();
  const groups = groupByDay(page, keys);
  const showMailbox = new Set(runs.map((r) => r.mailboxEmail)).size > 1;

  return (
    <div className="surface max-w-3xl rounded-2xl p-4 sm:p-5">
      <fieldset className="m-0 mb-4 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
        <legend className="sr-only">Filter history</legend>
        <FilterChip
          active={filter !== "problems"}
          onClick={() => setFilter("notable")}
        >
          Imports and problems
        </FilterChip>
        <FilterChip
          active={filter === "problems"}
          onClick={() => setFilter("problems")}
        >
          Problems only
          <span className="tabular-nums opacity-70">{problems.length}</span>
        </FilterChip>
      </fieldset>

      {runs.length === 0 ? (
        <EmptyState
          icon={History}
          title="Nothing here yet"
          description="Once a rule is on, this shows what it imported and any problems."
        />
      ) : visible.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground text-pretty">
          {filter === "problems"
            ? "No problems in the last 30 days."
            : "Nothing was imported in the latest checks."}
        </p>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => (
            <section key={group.key} aria-label={group.label}>
              <h3 className="mb-1 text-xs font-semibold text-muted-foreground text-balance">
                {group.label}
              </h3>
              <ol className="relative">
                <span
                  aria-hidden="true"
                  className="absolute top-3 bottom-3 left-[7px] w-px bg-border"
                />
                {collapse(group.runs).map((entry) =>
                  entry.kind === "run" ? (
                    <RunNode
                      key={entry.run.id}
                      run={entry.run}
                      showMailbox={showMailbox}
                    />
                  ) : (
                    <BatchNode
                      key={entry.runs[0].id}
                      runs={entry.runs}
                      showMailbox={showMailbox}
                    />
                  ),
                )}
              </ol>
            </section>
          ))}
          {visible.length > shown ? (
            <Button
              variant="outline"
              size="sm"
              className="w-full sm:w-auto"
              onClick={() => setShown((n) => n + PAGE)}
            >
              Show {Math.min(PAGE, visible.length - shown)} more
            </Button>
          ) : null}
        </div>
      )}

      {filter !== "problems" && hidden > 0 ? (
        <Button
          variant="ghost"
          className="mt-4 pointer-coarse:min-h-11"
          onClick={() => {
            setShown(PAGE);
            setFilter(filter === "all" ? "notable" : "all");
          }}
        >
          {filter === "all"
            ? "Hide checks that found nothing"
            : "Show all checks"}
        </Button>
      ) : null}
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30",
        active
          ? "border-accent-foreground/20 bg-accent text-accent-foreground"
          : "border-border bg-card text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** Shared chrome of an entry: the outcome node, a tappable summary, a detail pane. */
function Node({
  id,
  tone,
  quiet,
  title,
  summary,
  problem,
  problemTone,
  children,
}: {
  id: string;
  tone: "emerald" | "amber" | "rose";
  quiet: boolean;
  title: React.ReactNode;
  summary: string;
  problem: string | null;
  problemTone: "amber" | "rose";
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailId = `run-${id}`;
  return (
    <li className="relative">
      <span
        aria-hidden="true"
        className={cn(
          "absolute top-[18px] left-[2px] size-[11px] rounded-full border-2",
          quiet ? "border-muted-foreground/50 bg-card" : NODE[tone],
        )}
      />
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailId}
        onClick={() => setExpanded((v) => !v)}
        className="flex min-h-11 w-full items-start gap-2 rounded-xl py-2 pr-1 pl-7 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm">{title}</span>
          <span
            className={cn(
              "block text-xs",
              quiet ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {summary}
          </span>
          {problem ? (
            <span
              className={cn(
                "mt-0.5 line-clamp-2 block text-xs",
                problemTone === "rose" ? "text-destructive" : "text-warning",
              )}
            >
              {problem}
            </span>
          ) : null}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "mt-1 size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none",
            expanded && "rotate-180",
          )}
        />
      </button>
      <div
        id={detailId}
        inert={!expanded}
        className={cn(
          "grid transition-opacity duration-200 ease-out motion-reduce:transition-none",
          expanded
            ? "grid-rows-[1fr] opacity-100"
            : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-2 pt-1 pr-1 pb-3 pl-7">{children}</div>
        </div>
      </div>
    </li>
  );
}

function RunNode({
  run,
  showMailbox,
}: {
  run: MailActivityRun;
  showMailbox: boolean;
}) {
  const outcome = OUTCOME[run.outcome] ?? OUTCOME.ok;
  const quiet = run.outcome === "ok" && run.imported + run.failed === 0;
  const failed = run.failed > 0 && run.outcome === "ok";
  const tone = failed ? "rose" : outcome.tone;
  const seconds = Math.max(
    1,
    Math.round(
      (new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) /
        1000,
    ),
  );

  return (
    <Node
      id={run.id}
      tone={tone}
      quiet={quiet}
      title={
        <>
          <span className="font-semibold tabular-nums">
            <Clock iso={run.startedAt} />
          </span>
          <span className="text-muted-foreground">
            {" "}
            · {TRIGGER_LABEL[run.trigger] ?? run.trigger}
            {showMailbox ? ` · ${run.mailboxEmail}` : ""}
          </span>
        </>
      }
      summary={counts(run)}
      problem={firstLine(run.error)}
      problemTone={run.outcome === "failed" ? "rose" : "amber"}
    >
      {run.error ? (
        <InlineAlert tone={run.outcome === "failed" ? "error" : "warning"}>
          {run.error}
        </InlineAlert>
      ) : null}
      {run.queries.length > 0 ? (
        <ul className="space-y-1">
          {run.queries.map((q) => (
            <li key={q.queryId} className="text-xs">
              <Link
                href={ruleHref(q.queryId)}
                className="inline-flex items-center font-medium underline underline-offset-2 pointer-coarse:min-h-11"
              >
                {q.name}
              </Link>
              <span className="text-muted-foreground"> — {counts(q)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-muted-foreground text-pretty">
        {outcome.label} · took {seconds}s
      </p>
      {run.imported > 0 ? (
        <div className="flex items-center gap-2">
          <SourceStamp
            source={run.mailboxEmail.split("@")[0] ?? run.mailboxEmail}
            date={run.startedAt}
            detail={`${run.mailboxEmail} · ${run.imported} imported`}
          />
          <span className="text-xs text-muted-foreground">
            {run.imported} imported from {run.mailboxEmail}
          </span>
        </div>
      ) : null}
      {run.imported > run.confirmed ? (
        <a
          href={REVIEW_HREF}
          className={cn(
            buttonVariants({ variant: "outline", size: "sm" }),
            "w-full sm:w-auto",
          )}
        >
          Review imported transactions
        </a>
      ) : null}
    </Node>
  );
}

/** Identical do-nothing runs in a row: one entry, the times listed inside. */
function BatchNode({
  runs,
  showMailbox,
}: {
  runs: MailActivityRun[];
  showMailbox: boolean;
}) {
  const first = runs[0];
  const outcome = OUTCOME[first.outcome] ?? OUTCOME.ok;
  const newest = first.startedAt;
  const oldest = runs[runs.length - 1].startedAt;
  const quiet = first.outcome === "ok";

  return (
    <Node
      id={first.id}
      tone={outcome.tone}
      quiet={quiet}
      title={
        <>
          <span className="font-semibold">
            {TRIGGER_LABEL[first.trigger] ?? first.trigger} ×{runs.length}
          </span>
          <span className="text-muted-foreground">
            {" "}
            · <Clock iso={oldest} /> – <Clock iso={newest} />
            {showMailbox ? ` · ${first.mailboxEmail}` : ""}
          </span>
        </>
      }
      summary={counts(first)}
      problem={firstLine(first.error)}
      problemTone={first.outcome === "failed" ? "rose" : "amber"}
    >
      {first.error ? (
        <InlineAlert tone={first.outcome === "failed" ? "error" : "warning"}>
          {first.error}
        </InlineAlert>
      ) : null}
      <p className="text-xs text-muted-foreground text-pretty">
        {outcome.label}, every time:{" "}
        <span className="tabular-nums">
          {runs.map((r, i) => (
            <span key={r.id}>
              {i > 0 ? ", " : ""}
              <Clock iso={r.startedAt} />
            </span>
          ))}
        </span>
      </p>
    </Node>
  );
}
