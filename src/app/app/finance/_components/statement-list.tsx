"use client";

import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  CirclePlus,
  Clock,
  FileText,
  KeyRound,
  TriangleAlert,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { EmptyState, StatusPill } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import type { FinanceStatementStatus } from "@/lib/db/schema/finance";
import { formatDayWithYear } from "@/lib/finance/model";
import type { StatementListItem } from "@/lib/finance/statement-queries";
import { cn } from "@/lib/utils";
import { STATEMENTS_HREF, statementHref } from "./mail-tabs";
import { DeleteAllStatements, DeleteStatement } from "./statement-delete";
import {
  BOOKS_ONLY_ID,
  canDelete,
  countAction,
  emptySteps,
  focusLost,
  isReading,
  type ListCount,
  listCounts,
  periodText,
  problemText,
  readingNotice,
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
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (!document.hidden) {
        timer = window.setInterval(() => router.refresh(), REFRESH_MS);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [active, router]);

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
      ? "Sender removed"
      : null;
  if (stuck) {
    return (
      <StatusPill tone="slate" icon={CircleAlert}>
        {sourceId ? stuck : "Sender removed"}
      </StatusPill>
    );
  }
  return (
    <StatusPill tone={STATUS[status].tone} icon={STATUS_ICON[status]}>
      {STATUS[status].label}
    </StatusPill>
  );
}

const COUNT_ICON: Record<ListCount["kind"], typeof Clock> = {
  matched: CircleCheck,
  added: CirclePlus,
  unclear: CircleHelp,
  books_only: CircleAlert,
  before_tracking: Clock,
};

const small = cn(buttonVariants({ variant: "outline", size: "sm" }));

export function StatementList({
  statements,
  total,
  page,
  pageSize,
  hasGmail,
  offSources,
}: {
  hasGmail: boolean;
  /** Ids of the senders turned off. */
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
  return (
    <section aria-labelledby="statement-list" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          ref={heading}
          tabIndex={-1}
          id="statement-list"
          className="text-base font-semibold outline-none"
        >
          Statements
        </h2>
        {total > 0 ? <DeleteAllStatements total={total} /> : null}
      </div>
      {total === 0 ? (
        <EmptyState
          icon={FileText}
          title="No statements yet"
          description="Check your books against your bank."
          action={
            <ol className="list-decimal space-y-1 pl-5 text-left text-sm text-muted-foreground">
              {emptySteps(hasGmail).map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          }
        />
      ) : (
        <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
          {statements.map((statement) => (
            <StatementRow
              key={statement.id}
              statement={statement}
              senderOff={offSources.includes(statement.sourceId ?? "")}
            />
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <nav
          aria-label="Pages"
          className="flex items-center justify-between gap-2"
        >
          <PageLink page={page - 1} pages={pages}>
            <ChevronLeft />
            Newer
          </PageLink>
          <p className="text-xs text-muted-foreground tabular-nums">
            Page {page} of {pages}
          </p>
          <PageLink page={page + 1} pages={pages}>
            Older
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
  const className = cn(small, "gap-1");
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
  senderOff,
}: {
  statement: StatementListItem;
  senderOff: boolean;
}) {
  const href = statementHref(statement.id);
  const checked = statement.status === "checked";
  const skipped = statement.status === "skipped";
  const counts = checked ? listCounts(statement) : [];
  const period = periodText(statement.periodStart, statement.periodEnd);
  // What tells one row's "Review" from another's to a screen reader.
  const named = statementNamed(statement);
  return (
    <li className="space-y-1 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Link
          href={href}
          className="flex min-w-0 flex-1 basis-48 items-center gap-1 rounded-md text-sm font-semibold hover:underline focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none pointer-coarse:min-h-11"
        >
          <span className="min-w-0 wrap-anywhere">
            {statementTitle(statement)}
          </span>
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        </Link>
        <StatementStatusPill
          status={statement.status}
          sourceId={statement.sourceId}
          mailboxRemoved={statement.mailboxRemoved}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
          {period ?? `Received ${formatDayWithYear(statement.receivedDay)}`}
          {statement.sender ? ` · ${statement.sender}` : ""}
        </p>
        {canDelete(statement) ? (
          <DeleteStatement statement={statement} named={named} />
        ) : null}
      </div>
      {checked && counts.length === 0 && statement.counts.dismissed === 0 ? (
        <p className="text-sm text-muted-foreground">No transactions.</p>
      ) : checked ? (
        <ul className="space-y-1">
          {counts.map((count) => {
            const Icon = COUNT_ICON[count.kind];
            const action = countAction(count.kind, statement);
            return (
              <li
                key={count.kind}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
              >
                <span className="flex min-w-0 flex-1 basis-40 items-center gap-2">
                  <Icon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  {count.text}
                </span>
                {action === "review" && statement.accountId ? (
                  <Link
                    href={reviewHref(statement.accountId)}
                    aria-label={`Review: ${named}`}
                    className={small}
                  >
                    Review
                  </Link>
                ) : action === "choose" ? (
                  <Link
                    href={href}
                    aria-label={`Choose: ${named}`}
                    className={small}
                  >
                    Choose
                  </Link>
                ) : action === "show" ? (
                  <Link
                    href={`${href}#${BOOKS_ONLY_ID}` as Route}
                    aria-label={`Show entries not on the statement: ${named}`}
                    className={small}
                  >
                    Show
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-pretty wrap-anywhere">
          {isReading(statement)
            ? "Reading it now. This page updates by itself."
            : problemText(statement, undefined, senderOff)}{" "}
          {!isReading(statement) &&
          !skipped &&
          statement.sourceId &&
          !statement.mailboxRemoved ? (
            <Link
              href={href}
              aria-label={`Fix this: ${named}`}
              className="inline-flex items-center font-medium text-accent-foreground underline pointer-coarse:min-h-11"
            >
              Fix this
            </Link>
          ) : null}
        </p>
      )}
    </li>
  );
}
