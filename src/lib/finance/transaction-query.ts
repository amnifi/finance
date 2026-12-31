import { z } from "zod";
import {
  financeTransactionDirectionEnum,
  financeTransactionSourceEnum,
  financeTransactionStatusEnum,
  financeTransactionTypeEnum,
} from "@/lib/db/schema/finance";
import { descendantIds } from "@/lib/finance/categories";
import { parseCurrency } from "@/lib/finance/currencies";
import { addDays, cycleWindow, parseDay } from "@/lib/finance/cycle";
import { semanticMatches } from "@/lib/finance/embedding-store";
import { parseEnum, single } from "@/lib/list-query";
import { dayStart, type loadCycles } from "./analytics";
import { parseMonth } from "./model";
import type {
  TransactionFilters as Filters,
  loadCategories,
  loadFinance,
} from "./queries";
import { parseAmountFilter, parseSort, SHEET_SORTS } from "./sheet-query";

const Q_MAX = 100;
function latest(a: Date | undefined, b: Date | undefined) {
  return a && b ? (a > b ? a : b) : (a ?? b);
}

function earliest(a: Date | undefined, b: Date | undefined) {
  return a && b ? (a < b ? a : b) : (a ?? b);
}

export async function transactionQuery(
  ownerId: string,
  query: Record<string, string | string[] | undefined>,
  data: Awaited<ReturnType<typeof loadFinance>>,
  categories: Awaited<ReturnType<typeof loadCategories>>,
  cycles: Awaited<ReturnType<typeof loadCycles>>,
) {
  // Unknown ids and values are dropped rather than trusted, as on the other
  // list pages: a stale bookmark falls back to the unfiltered view.
  const account = single(query.account);
  const category = single(query.category);
  const values = {
    q: single(query.q)?.trim().slice(0, Q_MAX) || undefined,
    account: data.accounts.some((a) => a.id === account) ? account : undefined,
    category: categories.some((c) => c.id === category) ? category : undefined,
    type: parseEnum(single(query.type), financeTransactionTypeEnum.enumValues),
    direction: parseEnum(
      single(query.direction),
      financeTransactionDirectionEnum.enumValues,
    ),
    status: parseEnum(
      single(query.status),
      financeTransactionStatusEnum.enumValues,
    ),
    source: parseEnum(
      single(query.source),
      financeTransactionSourceEnum.enumValues,
    ),
    month: parseMonth(single(query.month)) ?? undefined,
    cycle: cycles.some((c) => c.month === single(query.cycle))
      ? single(query.cycle)
      : undefined,
    from: parseDay(single(query.from)) ?? undefined,
    until: parseDay(single(query.until)) ?? undefined,
    uncategorised: single(query.uncategorised) === "1" ? "1" : undefined,
    to: data.accounts.some((a) => a.id === single(query.to))
      ? single(query.to)
      : undefined,
    payee: single(query.payee)?.trim().slice(0, Q_MAX) || undefined,
    notes: single(query.notes)?.trim().slice(0, Q_MAX) || undefined,
    currency: parseCurrency(single(query.currency)) ?? undefined,
    // Kept as typed, so the filter shows it back, but only when it reads.
    amount: parseAmountFilter(single(query.amount))
      ? single(query.amount)?.trim().slice(0, 40)
      : undefined,
  };
  const amountRange = parseAmountFilter(values.amount);
  const order = parseSort(single(query.sort), single(query.dir));
  const cycle = cycles.find((c) => c.month === values.cycle);
  const window = cycle ? cycleWindow(cycles, cycle.id) : null;
  const semantic = values.q ? await semanticMatches(ownerId, values.q) : null;
  const filters: Filters = {
    q: values.q,
    // A category the search names brings its subcategories along.
    semantic: semantic && {
      transactionIds: semantic.transactionIds,
      categoryIds: semantic.categoryIds.flatMap((id) => [
        id,
        ...descendantIds(categories, id),
      ]),
    },
    accountId: values.account,
    // A category filter includes everything filed under its subcategories.
    categoryIds: values.category
      ? [values.category, ...descendantIds(categories, values.category)]
      : undefined,
    type: values.type,
    direction: values.direction,
    status: values.status,
    source: values.source,
    month: values.month,
    // A cycle's window, narrowed further by a day range if both are set.
    from: latest(
      window?.start,
      values.from ? dayStart(values.from) : undefined,
    ),
    to: earliest(
      window?.end ?? undefined,
      values.until ? dayStart(addDays(values.until, 1)) : undefined,
    ),
    uncategorised: Boolean(values.uncategorised),
    toAccountId: values.to,
    payee: values.payee,
    notes: values.notes,
    currency: values.currency,
    amountMin: amountRange?.min,
    amountMax: amountRange?.max,
  };

  return { values, filters, order, cycle };
}

const field = z.string().max(100).optional();
export const browseFilters = z.object({
  q: field,
  account: field,
  to: field,
  category: field,
  payee: field,
  notes: field,
  amount: z
    .string()
    .max(40)
    .optional()
    .describe("Rupees, e.g. 500, >=500 or 100-500"),
  currency: field,
  month: field,
  cycle: field,
  from: field,
  until: field,
  uncategorised: z.literal("1").optional(),
  type: z.enum(financeTransactionTypeEnum.enumValues).optional(),
  direction: z.enum(financeTransactionDirectionEnum.enumValues).optional(),
  status: z.enum(financeTransactionStatusEnum.enumValues).optional(),
  source: z.enum(financeTransactionSourceEnum.enumValues).optional(),
  sort: z.enum(SHEET_SORTS).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
});
