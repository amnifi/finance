import type {
  FinanceTransactionDirection,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";
import type { BatchKind } from "./batch";
import { amountInputValue, parseAmount } from "./model";

/**
 * How the transactions sheet filters and sorts, as read from the page's URL.
 * Pure, so the readings are tested without a database.
 */

/** Columns the sheet can be sorted by. Date, newest first, is the default. */
export const SHEET_SORTS = [
  "date",
  "description",
  "account",
  "kind",
  "to",
  "amount",
  "currency",
  "category",
  "counterparty",
  "notes",
] as const;

export type SheetSort = (typeof SHEET_SORTS)[number];
export type SortDirection = "asc" | "desc";

export const DEFAULT_SORT: { sort: SheetSort; dir: SortDirection } = {
  sort: "date",
  dir: "desc",
};

export function parseSort(
  sort: string | undefined,
  dir: string | undefined,
): { sort: SheetSort; dir: SortDirection } {
  const column = SHEET_SORTS.find((s) => s === sort);
  if (!column) return DEFAULT_SORT;
  return { sort: column, dir: dir === "asc" ? "asc" : "desc" };
}

/**
 * The next sort when a column heading is pressed: a new column starts
 * descending for dates and amounts (biggest, latest first) and ascending for
 * text; the same column flips.
 */
export function nextSort(
  current: { sort: SheetSort; dir: SortDirection },
  column: SheetSort,
): { sort: SheetSort; dir: SortDirection } {
  if (current.sort === column) {
    return { sort: column, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return {
    sort: column,
    dir: column === "date" || column === "amount" ? "desc" : "asc",
  };
}

/** An amount range in minor units, either end open. */
export type AmountRange = { min?: number; max?: number };

/**
 * Reads what was typed in the amount filter, the way a spreadsheet's number
 * filter reads it: `500` (exactly), `>500`, `>=500`, `<500`, `<=500`, or a
 * range `100-500`. Null when it can't be read, so a typo filters nothing.
 */
export function parseAmountFilter(
  input: string | undefined,
): AmountRange | null {
  const value = input?.trim().replace(/\s+/g, "");
  if (!value) return null;
  const compare = /^(>=|<=|>|<|=)?(.+)$/.exec(value);
  const range = /^([^-]+?)(?:-|\.\.)([^-]+)$/.exec(value);
  if (range) {
    const low = parseAmount(range[1]);
    const high = parseAmount(range[2]);
    if (low == null || high == null || low < 0 || high < 0) return null;
    return { min: Math.min(low, high), max: Math.max(low, high) };
  }
  if (!compare) return null;
  const amount = parseAmount(compare[2]);
  if (amount == null || amount < 0) return null;
  switch (compare[1]) {
    case ">":
      return { min: amount + 1 };
    case ">=":
      return { min: amount };
    case "<":
      return amount > 0 ? { max: amount - 1 } : null;
    case "<=":
      return { max: amount };
    default:
      return { min: amount, max: amount };
  }
}

/**
 * The amount filter as the two boxes of its picker show it, in rupees: an
 * end left open is "". Unreadable text gives two empty boxes.
 */
export function amountBounds(input: string | undefined): {
  min: string;
  max: string;
} {
  const range = parseAmountFilter(input);
  return {
    min: amountInputValue(range?.min),
    max: amountInputValue(range?.max),
  };
}

/**
 * The amount filter's text for a picked minimum and maximum, in rupees:
 * `100-500`, `>=100`, `<=500`, or undefined when neither reads.
 */
export function amountFilterText(min: string, max: string): string | undefined {
  const low = parseAmount(min);
  const high = parseAmount(max);
  const lowOk = low != null && low >= 0;
  const highOk = high != null && high >= 0;
  if (lowOk && highOk) {
    return low === high
      ? amountInputValue(low)
      : `${amountInputValue(Math.min(low, high))}-${amountInputValue(Math.max(low, high))}`;
  }
  if (lowOk) return `>=${amountInputValue(low)}`;
  if (highOk) return `<=${amountInputValue(high)}`;
  return undefined;
}

/** A sheet "kind" as the type and direction it is stored as. */
export function kindFilter(kind: BatchKind): {
  type: FinanceTransactionType;
  direction?: FinanceTransactionDirection;
} {
  switch (kind) {
    case "bill":
      return { type: "bill_settlement" };
    case "transfer":
      return { type: "transfer" };
    case "in":
      return { type: "transaction", direction: "credit" };
    default:
      return { type: "transaction", direction: "debit" };
  }
}

/**
 * The kind a type and direction filter name, for the sheet's Type filter.
 * An older link with only a direction, or only "transaction", has no single
 * kind, so it reads as none.
 */
export function kindOf(
  type: FinanceTransactionType | undefined,
  direction: FinanceTransactionDirection | undefined,
): BatchKind | undefined {
  if (type === "bill_settlement") return "bill";
  if (type === "transfer") return "transfer";
  if (type === "transaction" && direction === "credit") return "in";
  if (type === "transaction" && direction === "debit") return "out";
  return undefined;
}

/**
 * The sheet's URL for a view: every filter that is set, the order unless it
 * is the default, and the page unless it is the first. Changing a filter or
 * the order leaves the page out, so the new view starts at its top.
 */
export function sheetHref(
  basePath: string,
  filters: Record<string, string | undefined>,
  order: { sort: SheetSort; dir: SortDirection },
  page = 1,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  if (order.sort !== DEFAULT_SORT.sort || order.dir !== DEFAULT_SORT.dir) {
    params.set("sort", order.sort);
    params.set("dir", order.dir);
  }
  if (page > 1) params.set("page", String(page));
  const search = params.toString();
  return `${basePath}${search ? `?${search}` : ""}`;
}

/**
 * The page numbers to offer: always the first and last, the current one with
 * a neighbour either side, and `null` for a gap. A gap of one page is shown
 * as that page instead, since "…" would take the same room.
 */
export function pageWindow(
  page: number,
  totalPages: number,
): (number | null)[] {
  const shown = new Set([1, totalPages, page - 1, page, page + 1]);
  const pages: (number | null)[] = [];
  for (let n = 1; n <= totalPages; n++) {
    const gapOfOne = !shown.has(n) && shown.has(n - 1) && shown.has(n + 1);
    if (shown.has(n) || gapOfOne) pages.push(n);
    else if (pages.at(-1) !== null) pages.push(null);
  }
  return pages;
}
