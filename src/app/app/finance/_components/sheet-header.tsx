"use client";

import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Columns3,
  Funnel,
  LoaderCircle,
  X,
} from "lucide-react";
import {
  startTransition,
  useEffect,
  useId,
  useOptimistic,
  useRef,
  useState,
} from "react";
import { useNavigate } from "@/components/app-shell/nav-progress";
import { Button } from "@/components/ui/button";
import { SearchSelect } from "@/components/ui/search-select";
import type {
  FinanceCategory,
  FinanceTransactionDirection,
  FinanceTransactionSource,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";
import {
  type AccountChoice,
  BATCH_COLUMNS,
  BATCH_KIND_LABEL,
  type BatchColumn,
  type BatchKind,
} from "@/lib/finance/batch";
import { type GridTrack, pinFits } from "@/lib/finance/column-widths";
import { CURRENCY_OPTIONS } from "@/lib/finance/currencies";
import {
  kindFilter,
  kindOf,
  nextSort,
  type SheetSort,
  type SortDirection,
  sheetHref,
} from "@/lib/finance/sheet-query";
import { cn } from "@/lib/utils";
import { AccountSelect } from "./account-select";
import { CategorySelect } from "./category-select";
import { rootFontPx } from "./column-resizer";
import { AmountRangeFilter, DateRangeFilter } from "./sheet-range-filters";
import { GRID_CELL, GRID_HEAD, PIN_ACTIONS, PIN_AMOUNT } from "./sheet-style";

/** How wide the amount is until it is resized, in rem. */
export const AMOUNT_REM = 7.5;

export const COLUMN_LABEL: Record<BatchColumn, string> = {
  date: "Date",
  description: "Description",
  account: "Account",
  kind: "Type",
  to: "To",
  amount: "Amount",
  currency: "Currency",
  category: "Category",
  counterparty: "Payee",
  notes: "Notes",
};

/** Row number, source, then the ten columns, from `lg` up. */
const COLUMN_TRACKS: readonly GridTrack[] = [
  { size: "4.25rem", min: 4.25 },
  { size: "9.25rem", min: 9.25 },
  { size: "7.75rem", min: 7.75, column: "date" },
  { size: "minmax(13rem,2fr)", min: 13, column: "description" },
  { size: "minmax(9rem,1.2fr)", min: 9, column: "account" },
  { size: "6.5rem", min: 6.5, column: "kind" },
  { size: "minmax(7rem,1.1fr)", min: 7, column: "to" },
  { size: `${AMOUNT_REM}rem`, min: AMOUNT_REM, column: "amount" },
  { size: "5.5rem", min: 5.5, column: "currency" },
  { size: "minmax(8rem,1.3fr)", min: 8, column: "category" },
  { size: "minmax(6rem,1fr)", min: 6, column: "counterparty" },
  { size: "minmax(6rem,1fr)", min: 6, column: "notes" },
];

/**
 * Room for a row's buttons, in rem: the form and the trash; those and
 * Restore; or those with Confirm and Ignore, while a row waits for review.
 */
export const ACTIONS_REM = { plain: 5, ignored: 7.75, review: 14 } as const;

/** The sheet's tracks with room at the end for a row's buttons. */
export function sheetTracks(actionsRem: number): readonly GridTrack[] {
  return [...COLUMN_TRACKS, { size: `${actionsRem}rem`, min: actionsRem }];
}

/** Where the sheet's frame puts its columns, for every line inside it. */
export const SHEET_VARS = {
  cols: "--batch-cols",
  min: "--batch-min",
} as const;

/**
 * The narrowest the grid gets from `lg` up; below it the sheet scrolls
 * sideways inside its frame rather than squeezing every column. Set on the
 * frame with the columns, so it grows as a column is dragged wider.
 */
export const GRID_MIN_WIDTH = "lg:min-w-(--batch-min)";

/** What the page's URL filters by, as the sheet shows it back. */
export type SheetFilterValues = {
  q?: string;
  account?: string;
  category?: string;
  type?: FinanceTransactionType;
  direction?: FinanceTransactionDirection;
  status?: string;
  source?: FinanceTransactionSource;
  month?: string;
  /** A pay cycle, by the month it is named for. */
  cycle?: string;
  /** First day of a range, `YYYY-MM-DD`. */
  from?: string;
  /** Last day of a range, `YYYY-MM-DD`, inclusive. */
  until?: string;
  /** "1" to show only transactions with no category. */
  uncategorised?: string;
  to?: string;
  payee?: string;
  notes?: string;
  /** As typed: `500`, `>500`, `100-500`. */
  amount?: string;
  /** An ISO code: rows typed in that currency. */
  currency?: string;
};

type Order = { sort: SheetSort; dir: SortDirection };

/** Filters a row of the sheet can set, apart from the status above it. */
const COLUMN_FILTERS = [
  "source",
  "account",
  "category",
  "type",
  "direction",
  "month",
  "cycle",
  "from",
  "until",
  "uncategorised",
  "to",
  "payee",
  "notes",
  "amount",
  "currency",
  "q",
] as const;

/** Worded as the Source column stamps its rows. */
const SOURCE_CHOICES: {
  value: FinanceTransactionSource | "";
  label: string;
}[] = [
  { value: "", label: "All" },
  { value: "gmail", label: "Bank email" },
  { value: "statement", label: "Statement" },
  { value: "manual", label: "Manual" },
];

const STATUS_TABS = [
  { value: "", label: "All" },
  { value: "needs_review", label: "Needs review" },
  { value: "confirmed", label: "Confirmed" },
  { value: "ignored", label: "Ignored" },
];

/** On a phone, sorting is a menu: the headings it would press are hidden. */
const SORT_CHOICES: { value: string; label: string }[] = [
  { value: "date:desc", label: "Date, newest first" },
  { value: "date:asc", label: "Date, oldest first" },
  { value: "amount:desc", label: "Amount, largest first" },
  { value: "amount:asc", label: "Amount, smallest first" },
  { value: "description:asc", label: "Description, A to Z" },
  { value: "account:asc", label: "Account, A to Z" },
  { value: "category:asc", label: "Category, A to Z" },
  { value: "counterparty:asc", label: "Payee, A to Z" },
];

// From `lg` up a filter sits flat in its row and only shows a box on hover
// or focus, so the row reads as part of the sheet's heading, not as data.
const CONTROL_CLASS =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-xs text-ellipsis shadow-xs outline-none transition-[color,box-shadow,border-color,background-color] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 lg:h-8 lg:rounded-md lg:border-transparent lg:px-[5px] lg:bg-transparent lg:shadow-none lg:hover:border-input lg:hover:bg-card lg:focus-visible:bg-card dark:bg-input/20 lg:dark:bg-transparent";

/** A filter that is set: tinted, so a narrowed sheet is plain to see. */
const ACTIVE_CLASS =
  "border-primary/50 bg-primary/5 font-medium text-primary lg:border-primary/30 lg:bg-primary/10 lg:dark:bg-primary/15";

/** The filter row's fill: opaque, as rows scroll away under it. */
const FILTER_FILL = "lg:bg-[color-mix(in_oklab,var(--muted)_25%,var(--card))]";

/** Where a filter sits in the phone panel: the wide ones take a full row. */
const FILTER_SPAN: Partial<Record<BatchColumn, string>> = {
  date: "col-span-2 sm:col-span-1",
  description: "col-span-2 lg:col-span-1",
  category: "col-span-2 sm:col-span-1",
};

/**
 * The sheet's status tabs over a scroller holding its column headings, a
 * filter for each column, and the rows (`children`), as in a spreadsheet: a heading sorts by its column (again to reverse), and a
 * filter applies to every page, not just the one shown. On a phone the
 * headings are gone, so the filters and a sort menu fold behind a button.
 *
 * From `lg` up the rows scroll in their own frame, no taller than the screen,
 * so the headings stay above them and the sideways scrollbar stays in reach.
 *
 * Changing the view reloads the page's rows, so it waits while the sheet has
 * unsaved edits to them (`locked`) rather than dropping them.
 */
export function SheetHeader({
  basePath,
  filters,
  order,
  cycles,
  accounts,
  categories,
  today,
  locked,
  onLocked,
  selectAll,
  columns,
  children,
}: {
  basePath: string;
  filters: SheetFilterValues;
  order: Order;
  /** Started cycles, newest first, as `{ month, label }`. */
  cycles: { month: string; label: string }[];
  accounts: AccountChoice[];
  categories: Pick<FinanceCategory, "id" | "parentId" | "kind" | "name">[];
  today: string;
  locked: boolean;
  onLocked: () => void;
  /** The tick box that selects every saved row, in the "#" heading. */
  selectAll?: React.ReactNode;
  /** Column resizing, from the sheet that owns the grid's frame. */
  columns?: {
    resizer: (column: BatchColumn, label: string) => React.ReactNode;
    customized: boolean;
    reset: () => void;
  };
  children: React.ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  usePinnedEdge(scroller);
  const navigate = useNavigate();
  const [current, setCurrent] = useOptimistic({ filters, order });
  const [isPending, setIsPending] = useOptimistic(false);
  const [open, setOpen] = useState(false);
  const id = useId();
  const activeCount = COLUMN_FILTERS.filter(
    (key) => current.filters[key],
  ).length;

  // Typed filters apply on Enter or on leaving the box; until then they are
  // only text. A new page brings back what it applied.
  const [text, setText] = useState({
    q: filters.q ?? "",
    payee: filters.payee ?? "",
    notes: filters.notes ?? "",
  });
  useEffect(() => {
    setText({
      q: filters.q ?? "",
      payee: filters.payee ?? "",
      notes: filters.notes ?? "",
    });
  }, [filters.q, filters.payee, filters.notes]);

  function apply(next: Partial<SheetFilterValues>, nextOrder?: Order) {
    if (locked) {
      onLocked();
      return;
    }
    const merged = { ...current.filters, ...next };
    const sorted = nextOrder ?? current.order;
    startTransition(() => {
      setCurrent({ filters: merged, order: sorted });
      setIsPending(true);
      navigate(sheetHref(basePath, merged, sorted));
    });
  }

  function applyText(key: keyof typeof text) {
    const value = text[key].trim() || undefined;
    if (value !== current.filters[key]) apply({ [key]: value });
  }

  function textInput(key: keyof typeof text, column: BatchColumn) {
    return (
      <input
        id={`${id}-${column}`}
        name={`filter-${key}`}
        type={key === "q" ? "search" : "text"}
        value={text[key]}
        placeholder={key === "q" ? "Search…" : "Contains…"}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setText((t) => ({ ...t, [key]: e.target.value }))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            applyText(key);
          }
        }}
        onBlur={() => applyText(key)}
        className={cn(CONTROL_CLASS, current.filters[key] && ACTIVE_CLASS)}
      />
    );
  }

  const kind = kindOf(current.filters.type, current.filters.direction);
  const dateSet = Boolean(
    current.filters.cycle ||
      current.filters.month ||
      current.filters.from ||
      current.filters.until,
  );
  const categoryValue = current.filters.uncategorised
    ? "none"
    : (current.filters.category ?? "");

  const controls: Record<BatchColumn, React.ReactNode> = {
    date: (
      <DateRangeFilter
        id={`${id}-date`}
        value={{
          cycle: current.filters.cycle,
          month: current.filters.month,
          from: current.filters.from,
          until: current.filters.until,
        }}
        cycles={cycles}
        today={today}
        onChange={(window) => apply(window)}
        className={cn(CONTROL_CLASS, dateSet && ACTIVE_CLASS)}
      />
    ),
    description: textInput("q", "description"),
    account: (
      <AccountSelect
        unstyled
        id={`${id}-account`}
        value={current.filters.account ?? ""}
        onValueChange={(value) => apply({ account: value || undefined })}
        className={cn(CONTROL_CLASS, current.filters.account && ACTIVE_CLASS)}
        accounts={accounts}
        extra={[{ value: "", label: "All" }]}
      />
    ),
    kind: (
      <SearchSelect
        unstyled
        id={`${id}-kind`}
        value={kind ?? ""}
        onValueChange={(next) => {
          const value = next as BatchKind | "";
          apply(
            value
              ? { direction: undefined, ...kindFilter(value) }
              : { type: undefined, direction: undefined },
          );
        }}
        className={cn(CONTROL_CLASS, kind && ACTIVE_CLASS)}
      >
        <option value="">All</option>
        {(Object.keys(BATCH_KIND_LABEL) as BatchKind[]).map((k) => (
          <option key={k} value={k}>
            {BATCH_KIND_LABEL[k]}
          </option>
        ))}
      </SearchSelect>
    ),
    to: (
      <AccountSelect
        unstyled
        id={`${id}-to`}
        value={current.filters.to ?? ""}
        onValueChange={(value) => apply({ to: value || undefined })}
        className={cn(CONTROL_CLASS, current.filters.to && ACTIVE_CLASS)}
        accounts={accounts}
        extra={[{ value: "", label: "All" }]}
      />
    ),
    amount: (
      <AmountRangeFilter
        id={`${id}-amount`}
        value={current.filters.amount}
        onChange={(amount) => apply({ amount })}
        className={cn(CONTROL_CLASS, current.filters.amount && ACTIVE_CLASS)}
      />
    ),
    currency: (
      <SearchSelect
        unstyled
        id={`${id}-currency`}
        value={current.filters.currency ?? ""}
        onValueChange={(value) => apply({ currency: value || undefined })}
        className={cn(CONTROL_CLASS, current.filters.currency && ACTIVE_CLASS)}
        options={[{ value: "", label: "All" }, ...CURRENCY_OPTIONS]}
      />
    ),
    category: (
      <CategorySelect
        unstyled
        id={`${id}-category`}
        value={categoryValue}
        onValueChange={(value) =>
          apply(
            value === "none"
              ? { category: undefined, uncategorised: "1" }
              : {
                  category: value || undefined,
                  uncategorised: undefined,
                },
          )
        }
        className={cn(CONTROL_CLASS, categoryValue && ACTIVE_CLASS)}
        categories={categories}
        extra={[
          { value: "", label: "All" },
          { value: "none", label: "Uncategorised" },
        ]}
      />
    ),
    counterparty: textInput("payee", "counterparty"),
    notes: textInput("notes", "notes"),
  };

  function clearAll() {
    setText({ q: "", payee: "", notes: "" });
    apply(Object.fromEntries(COLUMN_FILTERS.map((key) => [key, undefined])));
  }

  return (
    <div
      className="space-y-2 lg:space-y-0"
      data-pending={isPending ? "" : undefined}
      aria-busy={isPending}
    >
      <div className="flex flex-wrap items-center gap-2 lg:px-3 lg:py-2.5">
        <fieldset className="flex min-w-0 gap-0.5 overflow-x-auto rounded-xl bg-muted p-1 lg:rounded-lg">
          <legend className="sr-only">Status</legend>
          {STATUS_TABS.map((tab) => {
            const active = (current.filters.status ?? "") === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                aria-pressed={active}
                onClick={() => apply({ status: tab.value || undefined })}
                className={cn(
                  "h-10 shrink-0 rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors lg:h-7 lg:rounded-md",
                  active
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </fieldset>
        <span className="flex-1" />
        {isPending ? (
          <LoaderCircle
            role="status"
            aria-label="Loading…"
            className="size-4 animate-spin text-muted-foreground"
          />
        ) : null}
        {activeCount > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-11 gap-1.5 text-xs lg:h-8"
            onClick={clearAll}
          >
            <X className="size-3.5" />
            Clear filters
          </Button>
        ) : null}
        {columns?.customized ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="hidden gap-1.5 text-xs lg:inline-flex"
            onClick={columns.reset}
          >
            <Columns3 />
            Reset columns
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 gap-1.5 text-xs lg:hidden"
          aria-expanded={open}
          aria-controls={`${id}-filters`}
          onClick={() => setOpen((value) => !value)}
        >
          <Funnel className="size-3.5" />
          Filter and sort
          {activeCount > 0 ? (
            <span className="rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground tabular-nums">
              {activeCount}
            </span>
          ) : null}
        </Button>
      </div>

      {/* Positioned, so the rows' visually hidden labels stay inside it. The
          scroll padding keeps a focused cell clear of the headings and of the
          pinned columns. */}
      <div
        ref={scroller}
        className="group/sheet space-y-2 lg:relative lg:isolate lg:max-h-[max(28rem,calc(100dvh-13rem))] lg:scroll-pt-[5.25rem] lg:scroll-pr-(--sheet-pinned) lg:data-[amount=flow]:scroll-pr-(--sheet-actions) lg:space-y-0 lg:overflow-auto"
      >
        <div
          className={cn(
            "contents lg:sticky lg:top-0 lg:z-[2] lg:block",
            GRID_MIN_WIDTH,
          )}
        >
          {/* The headings are the desktop's way to sort, so they stay reachable
          by keyboard and screen reader; each cell carries its own label. */}
          <div className={cn(GRID_HEAD, "lg:grid-cols-(--batch-cols)")}>
            <span className={cn("flex items-center gap-1 px-1.5", GRID_CELL)}>
              {selectAll}
              <span aria-hidden="true">#</span>
            </span>
            <span className={cn("flex items-center px-2.5", GRID_CELL)}>
              Source
            </span>
            {BATCH_COLUMNS.map((column) => {
              const active = current.order.sort === column;
              const Icon = !active
                ? ArrowUpDown
                : current.order.dir === "asc"
                  ? ArrowUp
                  : ArrowDown;
              return (
                <div
                  key={column}
                  data-head={column}
                  className={cn(
                    "relative min-w-0",
                    GRID_CELL,
                    column === "amount" && cn(PIN_AMOUNT, "lg:bg-muted"),
                  )}
                >
                  <button
                    type="button"
                    aria-label={`Sort by ${COLUMN_LABEL[column].toLowerCase()}${
                      active
                        ? `, now ${current.order.dir === "asc" ? "ascending" : "descending"}`
                        : ""
                    }`}
                    onClick={() => apply({}, nextSort(current.order, column))}
                    className={cn(
                      "group/sort flex h-10 w-full min-w-0 items-center gap-1 px-2.5 text-left transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
                      // The arrow leads, so the heading ends where the figures do.
                      column === "amount" && "flex-row-reverse text-right",
                      active && "text-foreground",
                    )}
                  >
                    <span className="truncate">{COLUMN_LABEL[column]}</span>
                    <Icon
                      className={cn(
                        "size-3 shrink-0",
                        !active &&
                          "opacity-0 group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60",
                      )}
                    />
                  </button>
                  {columns?.resizer(column, COLUMN_LABEL[column])}
                </div>
              );
            })}
            <span
              data-head="actions"
              className={cn(PIN_ACTIONS, "lg:bg-muted")}
            />
          </div>

          <div
            id={`${id}-filters`}
            className={cn(
              "surface mb-2 grid-cols-2 gap-2 rounded-2xl p-3 sm:grid-cols-4 lg:mb-0 lg:grid lg:grid-cols-(--batch-cols) lg:items-stretch lg:gap-0 lg:rounded-none lg:border-0 lg:border-t lg:border-border lg:p-0 lg:shadow-none",
              FILTER_FILL,
              open ? "grid" : "hidden",
            )}
          >
            <div className="col-span-2 space-y-1 sm:col-span-4 lg:hidden">
              <label
                htmlFor={`${id}-sort`}
                className="block text-xs font-semibold text-muted-foreground"
              >
                Sort
              </label>
              <SearchSelect
                unstyled
                id={`${id}-sort`}
                value={`${current.order.sort}:${current.order.dir}`}
                onValueChange={(value) => {
                  const [sort, dir] = value.split(":");
                  apply(
                    {},
                    { sort: sort as SheetSort, dir: dir as SortDirection },
                  );
                }}
                className={CONTROL_CLASS}
              >
                {SORT_CHOICES.some(
                  (c) =>
                    c.value === `${current.order.sort}:${current.order.dir}`,
                ) ? null : (
                  <option value={`${current.order.sort}:${current.order.dir}`}>
                    {COLUMN_LABEL[current.order.sort]},{" "}
                    {current.order.dir === "asc" ? "ascending" : "descending"}
                  </option>
                )}
                {SORT_CHOICES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </SearchSelect>
            </div>
            <span
              aria-hidden="true"
              className={cn(
                "hidden items-center px-2.5 text-xs text-muted-foreground lg:flex",
                GRID_CELL,
              )}
            >
              Filter
            </span>
            <div
              className={cn(
                "col-span-2 min-w-0 space-y-1 sm:col-span-1 lg:space-y-0 lg:p-1",
                GRID_CELL,
              )}
            >
              <label
                htmlFor={`${id}-source`}
                className="block text-xs font-semibold text-muted-foreground lg:sr-only"
              >
                Filter source
              </label>
              <SearchSelect
                unstyled
                id={`${id}-source`}
                value={current.filters.source ?? ""}
                onValueChange={(value) =>
                  apply({
                    source: (value || undefined) as
                      | FinanceTransactionSource
                      | undefined,
                  })
                }
                className={cn(
                  CONTROL_CLASS,
                  current.filters.source && ACTIVE_CLASS,
                )}
                options={SOURCE_CHOICES}
              />
            </div>
            {BATCH_COLUMNS.map((column) => (
              <div
                key={column}
                className={cn(
                  "min-w-0 space-y-1 lg:space-y-0 lg:p-1",
                  GRID_CELL,
                  FILTER_SPAN[column],
                  column === "amount" && cn(PIN_AMOUNT, FILTER_FILL),
                )}
              >
                <label
                  htmlFor={`${id}-${column}`}
                  className="block text-xs font-semibold text-muted-foreground lg:sr-only"
                >
                  {column === "description"
                    ? "Search"
                    : `Filter ${COLUMN_LABEL[column].toLowerCase()}`}
                </label>
                {controls[column]}
              </div>
            ))}
            <span className={cn("hidden lg:block", PIN_ACTIONS, FILTER_FILL)} />
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Marks the scroller with the pinned column the rest is passing under, in
 * `data-edge`, so that column shows an edge: the amount, the row's buttons
 * once the amount is back in its own place, or neither when all of it fits.
 * In `data-amount` it says whether the amount is pinned at all, or left in
 * the flow because it was dragged too wide for the frame.
 */
function usePinnedEdge(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const head = (column: string) =>
      el.querySelector<HTMLElement>(`[data-head="${column}"]`);
    const amount = head("amount");
    const before = head("to");
    const actions = head("actions");
    const update = () => {
      const pinned = (amount?.offsetWidth ?? 0) + (actions?.offsetWidth ?? 0);
      el.dataset.amount = pinFits(el.clientWidth, pinned, rootFontPx())
        ? "pinned"
        : "flow";
      // Pinned, the amount lies over the column before it.
      const over =
        before && amount
          ? before.getBoundingClientRect().right -
            amount.getBoundingClientRect().left
          : 0;
      const hidden = el.scrollWidth - el.clientWidth - el.scrollLeft;
      el.dataset.edge = over > 1 ? "amount" : hidden > 1 ? "actions" : "none";
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    // The headings' block is as wide as the grid: it grows with its columns.
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    if (amount) observer.observe(amount);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [ref]);
}
