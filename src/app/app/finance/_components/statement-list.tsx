"use client";

import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePlus,
  Clock,
  FileText,
  KeyRound,
  TriangleAlert,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { EmptyState, StatusPill } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import type { FinanceStatementStatus } from "@/lib/db/schema/finance";
import { formatDayWithYear } from "@/lib/finance/model";
import type { StatementListItem } from "@/lib/finance/statement-queries";
import { cn } from "@/lib/utils";
import { STATEMENTS_HREF, statementHref } from "./mail-tabs";
import {
  type ListCount,
  listCounts,
  periodText,
  reviewHref,
  STATUS,
  statementTitle,
} from "./statement-view";

const REFRESH_MS = 5000;

/** Reloads the page while something is being read and the tab is in view. */
export function RefreshWhileReading({ active }: { active: boolean }) {
  const router = useRouter();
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
  return null;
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
};

export function StatementStatusPill({
  status,
}: {
  status: FinanceStatementStatus;
}) {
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
};

const small = cn(buttonVariants({ variant: "outline", size: "sm" }));

export function StatementList({
  statements,
  total,
  page,
  pageSize,
}: {
  statements: StatementListItem[];
  total: number;
  page: number;
  pageSize: number;
}) {
  const pages = Math.ceil(total / pageSize);
  return (
    <section aria-labelledby="statement-list" className="space-y-2">
      <h2 id="statement-list" className="text-base font-semibold">
        Statements
      </h2>
      {total === 0 ? (
        <EmptyState
          icon={FileText}
          title="No statements yet"
          description="Check your books against your bank in three steps."
          action={
            <ol className="list-decimal space-y-1 pl-5 text-left text-sm text-muted-foreground">
              <li>Save the statement’s password under Secrets.</li>
              <li>Add the sender above.</li>
              <li>Choose “Check older statements” on that sender.</li>
            </ol>
          }
        />
      ) : (
        <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
          {statements.map((statement) => (
            <StatementRow key={statement.id} statement={statement} />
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

function StatementRow({ statement }: { statement: StatementListItem }) {
  const href = statementHref(statement.id);
  const checked = statement.status === "checked";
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
        <StatementStatusPill status={statement.status} />
      </div>
      <p className="text-xs text-muted-foreground wrap-anywhere">
        {periodText(statement.periodStart, statement.periodEnd) ??
          `Received ${formatDayWithYear(statement.receivedDay)}`}
        {statement.sender ? ` · ${statement.sender}` : ""}
      </p>
      {checked ? (
        <ul className="space-y-1">
          {listCounts(statement).map((count) => {
            const Icon = COUNT_ICON[count.kind];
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
                {count.kind === "added" && statement.accountId ? (
                  <Link
                    href={reviewHref(statement.accountId)}
                    className={small}
                  >
                    Review
                  </Link>
                ) : count.kind === "unclear" ? (
                  <Link href={href} className={small}>
                    Choose
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-pretty wrap-anywhere">
          {statement.status === "reading"
            ? "Reading it now. This page updates by itself."
            : (statement.error ?? "No reason was recorded.")}{" "}
          {statement.status !== "reading" && statement.sourceId ? (
            <Link
              href={href}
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
