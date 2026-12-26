import {
  AlertTriangle,
  ArrowUpRight,
  CircleHelp,
  PauseCircle,
} from "lucide-react";
import Link from "next/link";
import type { CoverageItem } from "@/lib/finance/statement-coverage";
import { getStatementCoverage } from "@/lib/finance/statement-coverage-data";

const labels: Record<CoverageItem["kind"], string> = {
  expected: "Expected",
  overdue: "Possibly overdue",
  missing: "Possible missing month",
  no_history: "Not enough history",
  paused: "Rule paused",
  unmapped: "Account not mapped",
  uncovered: "No rule linked",
};

/** Server-rendered, estimate-only statement coverage for overview and detail pages. */
export async function StatementCoverage({
  ownerId,
  compact = false,
}: {
  ownerId: string;
  compact?: boolean;
}) {
  const items = (await getStatementCoverage(ownerId)).filter(
    (item) => !compact || item.kind !== "expected",
  );
  if (compact && !items.length) return null;
  const shown = compact ? items.slice(0, 3) : items;
  const Icon = items.some(
    (item) => item.kind === "overdue" || item.kind === "missing",
  )
    ? AlertTriangle
    : items.some((item) => item.kind === "paused")
      ? PauseCircle
      : CircleHelp;
  return (
    <section
      aria-labelledby="statement-coverage-title"
      className="space-y-3 rounded-2xl border border-border bg-card p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground"
            aria-hidden="true"
          >
            <Icon className="size-4" />
          </span>
          <div className="min-w-0 wrap-anywhere">
            <h2 id="statement-coverage-title" className="font-semibold">
              Statement coverage
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              An estimate from checked statements and mail received. It cannot
              confirm that a bank issued a statement or that all mail is
              connected.
            </p>
          </div>
        </div>
        <Link
          href="/app/finance/automation/settings/statements"
          className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-medium text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="hidden sm:inline">Manage rules</span>
          <span className="sm:hidden">Review</span>
          <ArrowUpRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
      {items.length === 0 ? (
        <p className="rounded-xl bg-muted/50 p-3 text-sm text-muted-foreground">
          No coverage gaps were estimated from the available history.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {shown.map((item, index) => (
            <li
              key={`${item.kind}:${item.accountId ?? item.sourceId}:${item.expectedMonth ?? index}`}
              className="flex flex-col gap-1 p-3 md:flex-row md:items-start md:justify-between md:gap-4"
            >
              <div className="min-w-0 wrap-anywhere">
                <p className="text-sm font-medium">
                  {item.accountName ?? item.sourceName ?? "Statement rule"}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {labels[item.kind]}
                  </span>
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {item.detail}
                </p>
              </div>
              {item.lastReceivedDay ? (
                <p className="shrink-0 text-xs text-muted-foreground">
                  Last checked period received {item.lastReceivedDay}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {compact && items.length > shown.length ? (
        <Link
          href="/app/finance/automation/statements#statement-coverage-title"
          className="inline-flex min-h-11 items-center text-sm font-medium"
        >
          View {items.length - shown.length} more coverage items →
        </Link>
      ) : null}
      {!compact ? (
        <Link
          href="/app/finance/automation/settings/statements"
          className="inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Import previous statements
          <ArrowUpRight className="size-4" aria-hidden="true" />
        </Link>
      ) : null}
    </section>
  );
}
