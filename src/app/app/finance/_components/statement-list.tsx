"use client";

import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  Clock,
  FileLock2,
  FileText,
  KeyRound,
  TriangleAlert,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  EmptyState,
  IconTile,
  StatusPill,
} from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import type { FinanceStatementStatus } from "@/lib/db/schema/finance";
import { formatDayWithYear } from "@/lib/finance/model";
import type { StatementListItem } from "@/lib/finance/statement-queries";
import { cn } from "@/lib/utils";
import { STATEMENTS_HREF, statementHref } from "./mail-tabs";
import { DeleteStatement } from "./statement-delete";
import {
  BOOKS_ONLY_ID,
  canDelete,
  countAction,
  emptySteps,
  focusLost,
  isReading,
  listCounts,
  openText,
  periodText,
  problemText,
  RECONCILIATION,
  RECONCILIATION_ORDER,
  type ReconciliationState,
  readingNotice,
  reconciliationState,
  reviewHref,
  STATUS,
  statementNamed,
  statementTitle,
} from "./statement-view";

const REFRESH_MS = 5000;

/**
 * Reloads the page while something is being read, or a check was just
 * started, and the tab is in view. Says when reading ends.
 */
export function RefreshWhileReading({
  statements,
  watching = false,
}: {
  statements: Pick<StatementListItem, "id" | "status" | "mailboxRemoved">[];
  watching?: boolean;
}) {
  const router = useRouter();
  const active = statements.some(isReading) || watching;
  const readingIds = statements
    .filter(isReading)
    .map((s) => s.id)
    .join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: restart the timeout for a new set of statements.
  useEffect(() => {
    if (!active) return;
    // Stop polling a stalled worker, including when a processing row is off page.
    const until = Date.now() + 5 * 60_000;
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (!document.hidden) {
        timer = window.setInterval(() => {
          if (Date.now() >= until) window.clearInterval(timer);
          else router.refresh();
        }, REFRESH_MS);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [active, router, readingIds]);

  const seen = useRef<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const next = readingNotice(seen.current, statements);
    seen.current = next.seen;
    if (next.notice !== null) setNotice(next.notice);
  }, [statements]);
  return (
    <p role="status" className="sr-only">
      {notice}
    </p>
  );
}

/** How long to look for a started check's first statement. */
const WATCH_MS = 60_000;

const STATE_ICON: Record<ReconciliationState, typeof Clock> = {
  unresolved: CircleAlert,
  blocked: TriangleAlert,
  processing: Clock,
  reconciled: CircleCheck,
  skipped: CircleMinus,
};

/** Whether the books and the statement agree, which the PDF alone can't say. */
export function ReconciliationPill({ state }: { state: ReconciliationState }) {
  return (
    <StatusPill tone={RECONCILIATION[state].tone} icon={STATE_ICON[state]}>
      {RECONCILIATION[state].label}
    </StatusPill>
  );
}

const STATUS_ICON: Record<FinanceStatementStatus, typeof Clock> = {
  checked: CircleCheck,
  reading: Clock,
  needs_password: KeyRound,
  needs_account: CircleHelp,
  unreadable: TriangleAlert,
  not_balanced: TriangleAlert,
  failed: TriangleAlert,
  duplicate: FileText,
  skipped: CircleMinus,
};

export function StatementStatusPill({
  status,
  sourceId,
  mailboxRemoved,
}: {
  status: FinanceStatementStatus;
  sourceId: string | null;
  mailboxRemoved: boolean;
}) {
  // Nothing can be done about these from here, so the pill doesn't ask.
  const stuck = mailboxRemoved
    ? "Gmail disconnected"
    : !sourceId && status !== "checked" && status !== "reading"
      ? "Rule removed"
      : null;
  if (stuck) {
    return (
      <StatusPill tone="slate" icon={CircleAlert}>
        {sourceId ? stuck : "Rule removed"}
      </StatusPill>
    );
  }
  return (
    <StatusPill tone={STATUS[status].tone} icon={STATUS_ICON[status]}>
      {STATUS[status].label}
    </StatusPill>
  );
}

export function StatementList({
  statements,
  total,
  states,
  checking = false,
  page,
  pageSize,
  hasGmail,
  offSources,
}: {
  /** Statements in each state, across all pages. */
  states: Record<ReconciliationState, number>;
  /** A rule was just saved, and its check has started. */
  checking?: boolean;
  hasGmail: boolean;
  /** Ids of the rules turned off. */
  offSources: string[];
  statements: StatementListItem[];
  total: number;
  page: number;
  pageSize: number;
}) {
  const pages = Math.ceil(total / pageSize);
  const heading = useRef<HTMLHeadingElement>(null);
  const before = useRef(total);
  // A deleted row takes its button away, so focus moves to the heading.
  useEffect(() => {
    if (total < before.current && focusLost()) heading.current?.focus();
    before.current = total;
  }, [total]);
  // A check just started has no row yet, so look for one for a while.
  const [watching, setWatching] = useState(checking);
  useEffect(() => {
    if (!checking) return;
    setWatching(true);
    const timer = window.setTimeout(() => setWatching(false), WATCH_MS);
    return () => window.clearTimeout(timer);
  }, [checking]);
  return (
    <section aria-labelledby="statement-list" className="space-y-2">
      <RefreshWhileReading
        statements={statements}
        // Ones being read may be on a later page.
        watching={watching || states.processing > 0}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          ref={heading}
          tabIndex={-1}
          id="statement-list"
          className="text-base font-semibold tracking-tight outline-none"
        >
          Statements
        </h2>
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium text-accent-foreground"
          href="/app/finance/automation/settings/statements"
        >
          Manage rules →
        </Link>
      </div>
      {total > 0 ? (
        <dl aria-label="All statements" className="flex flex-wrap gap-2">
          {(["unresolved", "blocked", "processing", "reconciled"] as const).map(
            (state) => (
              <div
                key={state}
                className="flex-1 rounded-xl border border-border bg-card px-3 py-2"
              >
                <dt className="text-xs text-muted-foreground">
                  {RECONCILIATION[state].label}
                </dt>
                <dd className="text-lg font-semibold tabular-nums">
                  {states[state]}
                </dd>
              </div>
            ),
          )}
        </dl>
      ) : null}
      {total === 0 ? (
        <EmptyState
          icon={FileText}
          title="No statements yet"
          description="Check your books against your bank."
          action={
            <div>
              <ol className="list-decimal space-y-1 pl-5 text-left text-sm text-muted-foreground">
                {emptySteps(hasGmail).map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <Link
                href="/app/finance/automation/setup"
                className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-accent-foreground"
              >
                Start guided setup →
              </Link>
            </div>
          }
        />
      ) : (
        RECONCILIATION_ORDER.map((state) => {
          const rows = statements.filter(
            (s) => reconciliationState(s) === state,
          );
          return rows.length === 0 ? null : (
            <div key={state} className="space-y-1.5">
              <h3 className="text-sm font-semibold text-muted-foreground">
                {RECONCILIATION[state].heading}
              </h3>
              <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
                {rows.map((statement) => (
                  <StatementRow
                    key={statement.id}
                    statement={statement}
                    ruleOff={offSources.includes(statement.sourceId ?? "")}
                  />
                ))}
              </ul>
            </div>
          );
        })
      )}
      {pages > 1 ? (
        <nav
          aria-label="Pages"
          className="flex items-center justify-between gap-2"
        >
          <PageLink page={page - 1} pages={pages}>
            <ChevronLeft />
            Previous
          </PageLink>
          <p className="text-xs text-muted-foreground tabular-nums">
            Page {page} of {pages}
          </p>
          <PageLink page={page + 1} pages={pages}>
            Next
            <ChevronRight />
          </PageLink>
        </nav>
      ) : null}
    </section>
  );
}

function PageLink({
  page,
  pages,
  children,
}: {
  page: number;
  pages: number;
  children: React.ReactNode;
}) {
  const className = buttonVariants({
    variant: "outline",
    size: "sm",
    className: "min-h-11",
  });
  return page >= 1 && page <= pages ? (
    <Link
      href={`${STATEMENTS_HREF}?page=${page}` as Route}
      className={className}
    >
      {children}
    </Link>
  ) : (
    <span aria-disabled="true" className={cn(className, "opacity-40")}>
      {children}
    </span>
  );
}

function StatementRow({
  statement,
  ruleOff,
}: {
  statement: StatementListItem;
  ruleOff: boolean;
}) {
  const href = statementHref(statement.id);
  const checked = statement.status === "checked";
  const reading = isReading(statement);
  const counts = checked ? listCounts(statement) : [];
  const period = periodText(statement.periodStart, statement.periodEnd);
  const named = statementNamed(statement);
  const canFix =
    !checked &&
    !reading &&
    statement.status !== "skipped" &&
    statement.sourceId &&
    !statement.mailboxRemoved;
  const needsPassword = statement.status === "needs_password";
  const state = reconciliationState(statement);
  const needsReview = state === "unresolved";
  const action = canFix
    ? needsPassword
      ? "Fix password"
      : "Fix this"
    : needsReview
      ? "Review"
      : "View";
  const description = checked
    ? openText(statement) ||
      counts.map((count) => count.text).join(" · ") ||
      (statement.counts.dismissed === 0 ? "No transactions." : "")
    : reading
      ? "Reading it now. This page updates by itself."
      : problemText(statement, undefined, ruleOff);
  const secondaryLink = buttonVariants({
    variant: "ghost",
    size: "sm",
    className: "min-h-11",
  });

  return (
    <li>
      <Link
        href={href}
        aria-label={`${action}: ${named}`}
        className="flex min-h-11 items-center gap-2.5 px-3 py-3 hover:bg-accent/50 focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none focus-visible:ring-inset md:gap-3.5 md:px-4"
      >
        <IconTile
          icon={
            needsPassword
              ? FileLock2
              : checked && !needsReview
                ? CircleCheck
                : FileText
          }
          tone={
            canFix ? "amber" : checked && !needsReview ? "emerald" : "brand"
          }
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-semibold wrap-anywhere">
            {statementTitle(statement)}
          </p>
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {period ?? `Received ${formatDayWithYear(statement.receivedDay)}`}
            {statement.ruleName ? ` · ${statement.ruleName}` : ""}
          </p>
          {description ? (
            <p className="text-xs text-muted-foreground wrap-anywhere">
              {description}
            </p>
          ) : null}
        </div>
        <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-accent-foreground">
          {action}
          <ChevronRight aria-hidden="true" className="size-4" />
        </span>
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-x-2 px-3 pb-2 md:pr-4 md:pl-[4.375rem]">
        {checked ? (
          <div className="flex flex-wrap items-center gap-2">
            <ReconciliationPill state={state} />
            <span className="text-xs text-muted-foreground">
              {STATUS.checked.label}
            </span>
          </div>
        ) : (
          <StatementStatusPill
            status={statement.status}
            sourceId={statement.sourceId}
            mailboxRemoved={statement.mailboxRemoved}
          />
        )}
        <div className="flex flex-wrap items-center gap-1">
          {countAction("added", statement) === "review" &&
          statement.accountId ? (
            <Link
              href={reviewHref(statement.accountId)}
              aria-label={`Review added transactions: ${named}`}
              className={secondaryLink}
            >
              Review added
            </Link>
          ) : null}
          {(statement.booksOnly ?? 0) > 0 && checked ? (
            <Link
              href={`${href}#${BOOKS_ONLY_ID}` as Route}
              aria-label={`Show entries not on the statement: ${named}`}
              className={secondaryLink}
            >
              Show entries
            </Link>
          ) : null}
          {canDelete(statement) ? (
            <DeleteStatement statement={statement} named={named} />
          ) : null}
        </div>
      </div>
    </li>
  );
}
