"use client";

import { ArrowDownToLine, Mail, Paperclip } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { EmptyState, StatusPill } from "@/components/brand/primitives";
import { SourceStamp } from "@/components/brand/source-stamp";
import type { Tone } from "@/components/brand/tone";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InlineAlert } from "@/components/ui/inline-alert";
import { toast } from "@/components/ui/toast";
import type { MailImportResult } from "@/lib/finance/mail-importer";
import type { MailImportState } from "@/lib/finance/mail-queries";
import {
  FINANCE_TIME_ZONE,
  financeDayKey,
  formatDayWithYear,
} from "@/lib/finance/model";
import { cn } from "@/lib/utils";
import { type MailSearchMessage, processSelectedMail } from "../mail/actions";
import { MailAvatar } from "./mail-avatar";

export const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: FINANCE_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});

/**
 * Today's mail by its time, older mail by its date — in the finance locale
 * and zone like every other Finance date, never the runtime's.
 */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  return financeDayKey(date) === financeDayKey(new Date())
    ? timeFormat.format(date)
    : formatDayWithYear(financeDayKey(date));
}

/** "Name <a@b>" reads as just the name in a list. */
export function displayName(address: string): string {
  const match = address.match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/);
  return match ? match[1] : address;
}

export const REVIEW_HREF = "/app/finance/transactions?status=needs_review";

/** One line saying what a run did, for a toast or the result banner. */
export function describeImport(result: MailImportResult): string {
  return [
    `${result.imported} imported`,
    result.skipped ? `${result.skipped} skipped` : null,
    result.failed ? `${result.failed} failed` : null,
    result.alreadyRead ? `${result.alreadyRead} already imported` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** How many emails one "Import selected" may carry — one importer run. */
const SELECT_MAX = 30;
/** How many emails show before "Show all". */
const PREVIEW = 5;

type Filter = "all" | "new" | "imported" | "failed" | "skipped";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "new", label: "Not imported" },
  { id: "imported", label: "Imported" },
  { id: "failed", label: "Failed" },
  { id: "skipped", label: "Skipped" },
];

function filterOf(message: MailSearchMessage): Exclude<Filter, "all"> {
  return message.importState?.status ?? "new";
}

/**
 * A message can be ticked unless processing it again could only duplicate:
 * its transaction still exists, or it was read through another Gmail account.
 */
export function selectable(message: MailSearchMessage): boolean {
  const state = message.importState;
  return !state || (!state.transactionId && !state.elsewhere);
}

export const STATE_PILL: Record<
  MailImportState["status"],
  { label: string; tone: Tone }
> = {
  imported: { label: "Imported", tone: "emerald" },
  skipped: { label: "Skipped", tone: "slate" },
  failed: { label: "Failed", tone: "rose" },
};

/**
 * Search results with what the importer made of each one, filters by that,
 * and ticking to process exactly the emails wanted. Filters and ticks work
 * on the results loaded so far; "Load more" brings in the next page.
 */
export function MailResults({
  mailboxId,
  messages,
  estimate,
  hasMore,
  loadingMore,
  onLoadMore,
  onOpen,
  onStates,
  importAll,
}: {
  mailboxId: string;
  messages: MailSearchMessage[];
  estimate: number;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpen: (id: string) => void;
  /** Fresh import states after a run, merged into the list in place. */
  onStates: (states: Record<string, MailImportState>) => void;
  /**
   * Importing every match of the query, offered while nothing is ticked and
   * the results are current. Null hides it.
   */
  importAll: {
    count: number;
    estimate: boolean;
    importing: boolean;
    disabled: boolean;
    onRun: () => void;
  } | null;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [processing, startProcessing] = useTransition();
  // A failed run stays on screen: a toast that fades would leave the list
  // looking as if nothing had happened.
  const [runError, setRunError] = useState<string | null>(null);
  // The result of the last successful run stays until dismissed or the next
  // run, so it is still there after the toast has faded.
  const [summary, setSummary] = useState<{
    tone: "success" | "info";
    title: string;
    description: string;
  } | null>(null);

  const counts = useMemo(() => {
    const out: Record<Filter, number> = {
      all: messages.length,
      new: 0,
      imported: 0,
      failed: 0,
      skipped: 0,
    };
    for (const m of messages) out[filterOf(m)]++;
    return out;
  }, [messages]);

  const matching =
    filter === "all"
      ? messages
      : messages.filter((m) => filterOf(m) === filter);
  // A few are enough to judge a rule by, and keep its next step in reach.
  const shown = expanded ? matching : matching.slice(0, PREVIEW);
  const shownSelectable = shown.filter(selectable);
  // Ticks survive filtering, but only ticks on loaded, still-selectable rows
  // count — a row imported meanwhile drops out on its own.
  const ticked = messages.filter((m) => selected.has(m.id) && selectable(m));
  const allShownTicked =
    shownSelectable.length > 0 &&
    shownSelectable.every((m) => selected.has(m.id));
  const someShownTicked = shownSelectable.some((m) => selected.has(m.id));

  function toggle(id: string, on: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleShown(on: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const m of shownSelectable) {
        if (on) next.add(m.id);
        else next.delete(m.id);
      }
      return next;
    });
  }

  function process() {
    const batch = ticked.slice(0, SELECT_MAX);
    if (batch.length === 0) return;
    setRunError(null);
    setSummary(null);
    startProcessing(async () => {
      const response = await processSelectedMail({
        mailboxId,
        messages: batch.map((m) => ({
          id: m.id,
          messageIdHeader: m.messageIdHeader,
        })),
      });
      if (!response.ok) {
        setRunError(response.error);
        return;
      }
      const { result, states } = response.data;
      onStates(states);
      setSelected((previous) => {
        const next = new Set(previous);
        for (const m of batch) if (m.id in states) next.delete(m.id);
        return next;
      });
      if (result.error) {
        // Emails the model never answered for are not recorded, so they stay
        // "Not imported" and ticked for another try.
        setRunError(`${describeImport(result)}. ${result.error}`);
        return;
      }
      setSummary({
        tone: result.imported > 0 ? "success" : "info",
        title:
          result.imported > 0
            ? `Imported ${result.imported} — they wait in review`
            : "Nothing new was imported",
        description: describeImport(result),
      });
      toast.add({
        type: "success",
        title: describeImport(result),
        description:
          result.imported > 0
            ? "New transactions wait in review until you confirm them."
            : undefined,
      });
    });
  }

  if (messages.length === 0) {
    return (
      <EmptyState
        icon={Mail}
        title="No emails match"
        description="Try fewer conditions, or set a group to match any of its conditions instead of all."
      />
    );
  }

  return (
    <section className="space-y-3" aria-label="Results">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <p aria-live="polite" className="text-sm font-medium tabular-nums">
          {messages.length}
          {hasMore ? ` of about ${Math.max(estimate, messages.length)}` : ""}{" "}
          {messages.length === 1 ? "email matches" : "emails match"}
        </p>
      </div>

      <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {FILTERS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
            className={cn(
              "inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-colors pointer-coarse:min-h-11",
              filter === id
                ? "bg-foreground text-background shadow-sm"
                : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {label}
            <span
              className={cn(
                "rounded-full px-1.5 text-xs font-semibold tabular-nums",
                filter === id ? "bg-background/20" : "bg-background/70",
              )}
            >
              {counts[id]}
            </span>
          </button>
        ))}
      </div>

      <div className="overflow-clip rounded-2xl border border-border bg-card shadow-soft">
        <div className="sticky top-14 z-10 flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-1.5 sm:px-4">
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox renders the control. */}
          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 pr-2 text-xs font-medium">
            <Checkbox
              checked={allShownTicked}
              indeterminate={someShownTicked && !allShownTicked}
              disabled={shownSelectable.length === 0}
              onCheckedChange={(on) => toggleShown(on)}
              aria-label="Select all shown"
            />
            {ticked.length > 0
              ? `${ticked.length} selected`
              : `Select all (${shownSelectable.length})`}
          </label>
          {ticked.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelected(new Set())}
            >
              Deselect
            </Button>
          ) : null}
        </div>

        {summary ? (
          <div className="flex items-start gap-2 border-b border-border p-3">
            <InlineAlert
              tone={summary.tone}
              title={summary.title}
              className="min-w-0 flex-1"
            >
              {summary.description}
            </InlineAlert>
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={() => setSummary(null)}
            >
              Dismiss
            </Button>
          </div>
        ) : null}

        {runError ? (
          <div className="border-b border-border p-3">
            <InlineAlert tone="error" title="Import stopped">
              {runError}
            </InlineAlert>
          </div>
        ) : null}

        {shown.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted-foreground text-pretty">
            No email shown so far is{" "}
            {FILTERS.find((f) => f.id === filter)?.label.toLowerCase()}.
            {hasMore ? " Load more to look further." : ""}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map((message) => (
              <ResultRow
                key={message.id}
                message={message}
                checked={selected.has(message.id)}
                onCheck={(on) => toggle(message.id, on)}
                onOpen={() => onOpen(message.id)}
              />
            ))}
          </ul>
        )}
      </div>

      {matching.length > shown.length ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            className="pointer-coarse:min-h-11"
            onClick={() => setExpanded(true)}
          >
            Show all {matching.length}
          </Button>
        </div>
      ) : hasMore ? (
        <div className="flex justify-center">
          <Button variant="outline" loading={loadingMore} onClick={onLoadMore}>
            Load more
          </Button>
        </div>
      ) : null}

      {ticked.length > 0 || importAll ? (
        <div className="sticky bottom-[calc(4.4rem+env(safe-area-inset-bottom))] z-10 flex rounded-2xl border border-border bg-card p-2 shadow-lift md:bottom-4 md:justify-end">
          {ticked.length > 0 ? (
            <Button
              size="lg"
              className="flex-1 gap-1.5 md:flex-none"
              loading={processing}
              disabled={processing}
              onClick={process}
            >
              {processing ? null : <ArrowDownToLine className="size-4" />}
              {processing
                ? "Importing…"
                : ticked.length > SELECT_MAX
                  ? `Import first ${SELECT_MAX} of ${ticked.length} selected`
                  : `Import ${ticked.length} selected`}
            </Button>
          ) : importAll ? (
            <Button
              size="lg"
              variant="outline"
              className="flex-1 gap-1.5 md:flex-none"
              loading={importAll.importing}
              disabled={importAll.disabled || processing}
              onClick={importAll.onRun}
            >
              {importAll.importing ? null : (
                <ArrowDownToLine className="size-4" />
              )}
              {importAll.importing
                ? "Importing…"
                : importAll.estimate
                  ? "Import all matches"
                  : `Import all ${importAll.count} ${importAll.count === 1 ? "match" : "matches"}`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function ResultRow({
  message,
  checked,
  onCheck,
  onOpen,
}: {
  message: MailSearchMessage;
  checked: boolean;
  onCheck: (on: boolean) => void;
  onOpen: () => void;
}) {
  const state = message.importState;
  const canTick = selectable(message);
  // Why a row cannot be ticked, read by screen readers as the checkbox's
  // description; the title attribute alone is only shown on hover.
  const reason = state?.elsewhere
    ? "Already imported through another Gmail account"
    : "Already has a transaction";
  const reasonId = `mail-reason-${message.id}`;
  return (
    <li
      className={cn(
        "flex min-w-0 items-stretch transition-colors",
        checked && canTick && "bg-primary/5",
      )}
    >
      {canTick ? null : (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox renders the control. */}
      <label
        className={cn(
          "flex w-11 shrink-0 items-start justify-center pt-[1.6rem] sm:w-12",
          canTick ? "cursor-pointer" : "cursor-not-allowed",
        )}
        title={canTick ? undefined : reason}
      >
        <Checkbox
          checked={checked && canTick}
          disabled={!canTick}
          onCheckedChange={(on) => onCheck(on)}
          aria-label={`Select ${message.subject || "message"}`}
          aria-describedby={canTick ? undefined : reasonId}
        />
      </label>
      <button
        type="button"
        onClick={onOpen}
        className="flex min-h-11 min-w-0 flex-1 gap-3 py-3.5 pr-3 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 sm:pr-4"
      >
        <span className="relative shrink-0">
          <MailAvatar label={displayName(message.from) || "?"} />
          {message.unread ? (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-primary ring-2 ring-card"
            />
          ) : null}
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex items-baseline gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm",
                message.unread ? "font-semibold" : "font-medium",
              )}
            >
              {displayName(message.from) || "(unknown sender)"}
            </span>
            {message.hasAttachment ? (
              <Paperclip
                aria-label="Has attachment"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            ) : null}
            <time
              dateTime={message.date}
              className="shrink-0 text-xs text-muted-foreground tabular-nums"
            >
              {formatDate(message.date)}
            </time>
          </span>
          <span
            className={cn(
              "block truncate text-sm",
              message.unread ? "text-foreground" : "text-foreground/85",
            )}
          >
            {message.subject || "(no subject)"}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {message.snippet}
          </span>
          {state ? (
            <span className="flex min-w-0 items-center gap-2 pt-1.5">
              <StatusPill tone={STATE_PILL[state.status].tone} dot>
                {state.elsewhere
                  ? `${STATE_PILL[state.status].label} · other account`
                  : STATE_PILL[state.status].label}
              </StatusPill>
              {state.status !== "imported" && state.error ? (
                <span
                  className={cn(
                    "min-w-0 truncate text-xs",
                    state.status === "failed"
                      ? "text-destructive"
                      : "text-muted-foreground",
                  )}
                  title={state.error}
                >
                  {state.error}
                </span>
              ) : null}
              {state.status === "imported" && !state.transactionId ? (
                <span className="text-xs text-muted-foreground">
                  Transaction deleted — tick to import again
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
        {message.unread ? <span className="sr-only">Unread</span> : null}
      </button>
      {state?.transactionId ? (
        <div className="flex shrink-0 items-start gap-0.5 pt-1.5 pr-1">
          <SourceStamp
            source={displayName(message.from) || "Mail"}
            date={message.date}
            detail={message.subject || undefined}
            size={36}
          />
          <Link
            href={REVIEW_HREF}
            className="flex min-h-11 items-center px-2 text-xs font-medium text-primary hover:underline"
          >
            Review
          </Link>
        </div>
      ) : null}
    </li>
  );
}
