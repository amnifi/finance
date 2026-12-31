import type { AnyColumn } from "drizzle-orm";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import {
  type FinanceSettlementItem,
  type FinanceTransaction,
  type FinanceTransactionDirection,
  type FinanceTransactionSource,
  type FinanceTransactionStatus,
  type FinanceTransactionType,
  financeAccounts,
  financeAttachments,
  financeCategories,
  financeCategoryRules,
  financeCreditLimitGroups,
  financeEmailImports,
  financeInstitutions,
  financeInstruments,
  financeMailboxes,
  financeRecurringBills,
  financeSettlementItems,
  financeSettlements,
  financeSettlementTemplateItems,
  financeSettlementTemplates,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { wallClockToUtc } from "@/lib/wall-clock";
import { countUncategorised } from "./analytics";
import { FINANCE_TIME_ZONE, financeDayKey, nextMonth } from "./model";
import {
  DEFAULT_SORT,
  type SheetSort,
  type SortDirection,
} from "./sheet-query";

/**
 * Everything the Finance pages show, for one account owner. The whole set is
 * small (tens of rows) and every view needs cross-references between the four
 * tables, so it is loaded at once and joined in memory.
 */
export async function loadFinance(ownerId: string) {
  const [institutions, limitGroups, accounts, instruments] = await Promise.all([
    db
      .select()
      .from(financeInstitutions)
      .where(eq(financeInstitutions.userId, ownerId))
      .orderBy(asc(financeInstitutions.name)),
    db
      .select()
      .from(financeCreditLimitGroups)
      .where(eq(financeCreditLimitGroups.userId, ownerId))
      .orderBy(asc(financeCreditLimitGroups.name)),
    db
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.userId, ownerId))
      .orderBy(asc(financeAccounts.type), asc(financeAccounts.name)),
    db
      .select()
      .from(financeInstruments)
      .where(eq(financeInstruments.userId, ownerId))
      .orderBy(asc(financeInstruments.type), asc(financeInstruments.label)),
  ]);
  return { institutions, limitGroups, accounts, instruments };
}

export type FinanceData = Awaited<ReturnType<typeof loadFinance>>;

/** The owner's categories, flat. `buildCategoryTree` nests them. */
export async function loadCategories(ownerId: string) {
  return db
    .select()
    .from(financeCategories)
    .where(eq(financeCategories.userId, ownerId))
    .orderBy(asc(financeCategories.name), asc(financeCategories.id));
}

/** What one category holds, for the categories page and before a delete. */
export type CategoryUsage = {
  categoryId: string;
  /**
   * Confirmed day-to-day spending this month (finance zone), in minor units.
   * Expense categories: money out less refunds. Income categories: money in
   * less money out. Card bill payments and transfers never count. Direct
   * only: subcategories are not rolled up.
   */
  monthSpendMinor: number;
  /** Every transaction filed directly in it, any status or month. */
  txnCount: number;
  /** Merchant rules that file into it; a delete without reassignment drops them. */
  ruleCount: number;
  recurringBillCount: number;
  /** Settlement lines, budget and bill lines alike. */
  settlementItemCount: number;
  templateItemCount: number;
};

/** Per-category usage for every category the owner has, in three grouped reads. */
export async function loadCategoryUsage(
  ownerId: string,
): Promise<CategoryUsage[]> {
  const t = financeTransactions;
  const c = financeCategories;
  const month = financeDayKey(new Date()).slice(0, 7);
  const start = monthStart(month);
  const end = monthStart(nextMonth(month));

  const countBy = async (
    table:
      | typeof financeRecurringBills
      | typeof financeSettlementItems
      | typeof financeSettlementTemplateItems
      | typeof financeCategoryRules,
  ) => {
    const rows = await db
      .select({ categoryId: table.categoryId, n: count() })
      .from(table)
      .where(eq(table.userId, ownerId))
      .groupBy(table.categoryId);
    return new Map(rows.map((r) => [r.categoryId, r.n]));
  };

  const [categories, txns, rules, bills, items, templateItems] =
    await Promise.all([
      db
        .select({ id: c.id, kind: c.kind })
        .from(c)
        .where(eq(c.userId, ownerId)),
      db
        .select({
          categoryId: t.categoryId,
          n: count(),
          debit:
            sql<number>`coalesce(sum(${t.amount}) filter (where ${t.status} = 'confirmed' and ${t.type} = 'transaction' and ${t.direction} = 'debit' and ${t.occurredAt} >= ${start} and ${t.occurredAt} < ${end}), 0)`.mapWith(
              Number,
            ),
          credit:
            sql<number>`coalesce(sum(${t.amount}) filter (where ${t.status} = 'confirmed' and ${t.type} = 'transaction' and ${t.direction} = 'credit' and ${t.occurredAt} >= ${start} and ${t.occurredAt} < ${end}), 0)`.mapWith(
              Number,
            ),
        })
        .from(t)
        .where(and(eq(t.userId, ownerId), sql`${t.categoryId} is not null`))
        .groupBy(t.categoryId),
      countBy(financeCategoryRules),
      countBy(financeRecurringBills),
      countBy(financeSettlementItems),
      countBy(financeSettlementTemplateItems),
    ]);
  const byCategory = new Map(txns.map((r) => [r.categoryId, r]));
  return categories.map(({ id, kind }) => {
    const row = byCategory.get(id);
    const debit = row?.debit ?? 0;
    const credit = row?.credit ?? 0;
    return {
      categoryId: id,
      monthSpendMinor: kind === "income" ? credit - debit : debit - credit,
      txnCount: row?.n ?? 0,
      ruleCount: rules.get(id) ?? 0,
      recurringBillCount: bills.get(id) ?? 0,
      settlementItemCount: items.get(id) ?? 0,
      templateItemCount: templateItems.get(id) ?? 0,
    };
  });
}

/** The count behind the "transactions have no category" nudge. */
export async function loadUncategorisedCount(ownerId: string): Promise<number> {
  return countUncategorised(ownerId);
}

export type TransactionFilters = {
  /** Either leg: a card's filter includes the bills paid to it. */
  accountId?: string;
  /** A category and everything under it; the caller expands the subtree. */
  categoryIds?: string[];
  /** Unset hides ignored transactions rather than showing every status. */
  status?: FinanceTransactionStatus;
  includeIgnored?: boolean;
  /** When matching a bill, compare the paying leg and its posted amount. */
  paymentOnly?: boolean;
  excludeTransactionId?: string;
  type?: FinanceTransactionType;
  direction?: FinanceTransactionDirection;
  /** How the row got here: typed in, read from bank mail, or a statement. */
  source?: FinanceTransactionSource;
  /** `YYYY-MM`, read in the finance zone. */
  month?: string;
  /** A window, `to` exclusive: a pay cycle. */
  from?: Date;
  to?: Date | null;
  /** Only rows with no category, for filing what's left. */
  uncategorised?: boolean;
  q?: string;
  /**
   * What `q` means rather than spells, from `semanticMatches`: these rows
   * and whatever is filed under these categories also match it.
   */
  semantic?: { transactionIds: string[]; categoryIds: string[] } | null;
  /** The account a transfer or bill went to. */
  toAccountId?: string;
  /** Part of the payee. */
  payee?: string;
  /** Part of the notes. */
  notes?: string;
  /** The currency a row was typed in: its original one, or its own. */
  currency?: string;
  /**
   * Minor units, both ends inclusive. Matches the rupee amount or, for a row
   * converted from another currency, the amount as typed, which is what the
   * sheet shows.
   */
  amountMin?: number;
  amountMax?: number;
};

/** `%text%` for `ilike`, with the pattern's own wildcards escaped. */
function contains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function monthStart(month: string): Date {
  // Midnight on the 1st always exists in a zone without DST, so this cannot
  // come back null for a month `parseMonth` accepted.
  return wallClockToUtc(`${month}-01T00:00`, FINANCE_TIME_ZONE) as Date;
}

function transactionWhere(ownerId: string, filters: TransactionFilters): SQL {
  const t = financeTransactions;
  const conditions: (SQL | undefined)[] = [
    eq(t.userId, ownerId),
    filters.excludeTransactionId
      ? ne(t.id, filters.excludeTransactionId)
      : undefined,
    filters.status
      ? eq(t.status, filters.status)
      : filters.includeIgnored
        ? undefined
        : ne(t.status, "ignored"),
  ];
  if (filters.accountId) {
    conditions.push(
      filters.paymentOnly
        ? eq(t.accountId, filters.accountId)
        : or(
            eq(t.accountId, filters.accountId),
            eq(t.settledAccountId, filters.accountId),
          ),
    );
  }
  if (filters.type) conditions.push(eq(t.type, filters.type));
  if (filters.categoryIds) {
    conditions.push(inArray(t.categoryId, filters.categoryIds));
  }
  if (filters.direction) conditions.push(eq(t.direction, filters.direction));
  if (filters.source) conditions.push(eq(t.source, filters.source));
  if (filters.month) {
    conditions.push(
      gte(t.occurredAt, monthStart(filters.month)),
      lt(t.occurredAt, monthStart(nextMonth(filters.month))),
    );
  }
  if (filters.from) conditions.push(gte(t.occurredAt, filters.from));
  if (filters.to) conditions.push(lt(t.occurredAt, filters.to));
  if (filters.uncategorised) {
    conditions.push(eq(t.type, "transaction"), isNull(t.categoryId));
  }
  if (filters.toAccountId) {
    conditions.push(eq(t.settledAccountId, filters.toAccountId));
  }
  if (filters.payee)
    conditions.push(ilike(t.counterparty, contains(filters.payee)));
  if (filters.notes) conditions.push(ilike(t.notes, contains(filters.notes)));
  if (filters.currency) {
    conditions.push(
      sql`coalesce(${t.originalCurrency}, ${t.currency}) = ${filters.currency}`,
    );
  }
  if (filters.amountMin != null || filters.amountMax != null) {
    const within = (column: typeof t.amount | typeof t.originalAmount) =>
      and(
        filters.amountMin != null ? gte(column, filters.amountMin) : undefined,
        filters.amountMax != null ? lte(column, filters.amountMax) : undefined,
      );
    conditions.push(
      filters.paymentOnly
        ? within(t.amount)
        : or(within(t.amount), within(t.originalAmount)),
    );
  }
  if (filters.q) {
    const pattern = contains(filters.q);
    conditions.push(
      or(
        ilike(t.description, pattern),
        ilike(t.counterparty, pattern),
        ilike(t.reference, pattern),
        ilike(t.notes, pattern),
        filters.semantic?.transactionIds.length
          ? inArray(t.id, filters.semantic.transactionIds)
          : undefined,
        filters.semantic?.categoryIds.length
          ? inArray(t.categoryId, filters.semantic.categoryIds)
          : undefined,
      ),
    );
  }
  return and(...conditions) as SQL;
}

const sortAccount = alias(financeAccounts, "sort_account");
const sortTarget = alias(financeAccounts, "sort_target");
const sortCategory = alias(financeCategories, "sort_category");

/** What each sheet column sorts on. Blanks sort last either way. */
function sortColumns(sort: SheetSort): (SQL | AnyColumn)[] {
  const t = financeTransactions;
  switch (sort) {
    case "description":
      return [sql`lower(${t.description})`];
    case "account":
      return [sql`lower(${sortAccount.name})`];
    case "kind":
      return [t.type, t.direction];
    case "to":
      return [sql`lower(${sortTarget.name})`];
    case "amount":
      return [t.amount];
    case "currency":
      return [sql`coalesce(${t.originalCurrency}, ${t.currency})`];
    case "category":
      return [sql`lower(${sortCategory.name})`];
    case "counterparty":
      return [sql`lower(${t.counterparty})`];
    case "notes":
      return [sql`lower(${t.notes})`];
    default:
      return [t.occurredAt];
  }
}

/**
 * One page of transactions with the email each came from, newest first
 * unless the sheet asks for another order. Ties fall back to newest first,
 * so a page boundary never shuffles.
 */
export async function listTransactions(
  ownerId: string,
  filters: TransactionFilters,
  page: { limit: number; offset: number },
  order: { sort: SheetSort; dir: SortDirection } = DEFAULT_SORT,
) {
  const by = order.dir === "asc" ? asc : desc;
  return db
    .select({
      transaction: financeTransactions,
      email: {
        subject: financeEmailImports.subject,
        fromAddress: financeEmailImports.fromAddress,
        receivedAt: financeEmailImports.receivedAt,
        mailbox: financeMailboxes.email,
      },
    })
    .from(financeTransactions)
    .leftJoin(
      financeEmailImports,
      eq(financeEmailImports.id, financeTransactions.emailImportId),
    )
    .leftJoin(
      financeMailboxes,
      eq(financeMailboxes.id, financeEmailImports.mailboxId),
    )
    .leftJoin(sortAccount, eq(sortAccount.id, financeTransactions.accountId))
    .leftJoin(
      sortTarget,
      eq(sortTarget.id, financeTransactions.settledAccountId),
    )
    .leftJoin(sortCategory, eq(sortCategory.id, financeTransactions.categoryId))
    .where(transactionWhere(ownerId, filters))
    .orderBy(
      ...sortColumns(order.sort).map((column) => sql`${by(column)} nulls last`),
      desc(financeTransactions.occurredAt),
      desc(financeTransactions.id),
    )
    .limit(page.limit)
    .offset(page.offset);
}

export type TransactionRow = Awaited<
  ReturnType<typeof listTransactions>
>[number];

/**
 * Totals over every transaction the filters match, not just the page shown.
 * Only confirmed rows count towards money in and out, and a bill settlement
 * never does: it moves money between your own accounts, and the purchases it
 * pays for were already counted as money out. It has its own total instead.
 * Rows still waiting for review are counted separately, across all of the
 * owner's transactions, since that is a to-do rather than part of the view.
 */
export async function summarizeTransactions(
  ownerId: string,
  filters: TransactionFilters,
) {
  const t = financeTransactions;
  const [[totals], [review]] = await Promise.all([
    db
      .select({
        count: count(),
        moneyIn:
          sql<number>`coalesce(sum(${t.amount}) filter (where ${t.type} = 'transaction' and ${t.direction} = 'credit' and ${t.status} = 'confirmed'), 0)`.mapWith(
            Number,
          ),
        moneyOut:
          sql<number>`coalesce(sum(${t.amount}) filter (where ${t.type} = 'transaction' and ${t.direction} = 'debit' and ${t.status} = 'confirmed'), 0)`.mapWith(
            Number,
          ),
        billsPaid:
          sql<number>`coalesce(sum(${t.amount}) filter (where ${t.type} = 'bill_settlement' and ${t.status} = 'confirmed'), 0)`.mapWith(
            Number,
          ),
      })
      .from(t)
      .where(transactionWhere(ownerId, filters)),
    db
      .select({ count: count() })
      .from(t)
      .where(and(eq(t.userId, ownerId), eq(t.status, "needs_review"))),
  ]);
  return { ...totals, needsReview: review.count };
}

/** Transactions waiting for review, for the Mail page's "Needs you" queue. */
export async function countNeedsReview(ownerId: string): Promise<number> {
  const t = financeTransactions;
  const [row] = await db
    .select({ count: count() })
    .from(t)
    .where(and(eq(t.userId, ownerId), eq(t.status, "needs_review")));
  return row?.count ?? 0;
}

/** The bills on each of these transactions, oldest first, by transaction id. */
export async function loadBills(ownerId: string, transactionIds: string[]) {
  if (transactionIds.length === 0) return {};
  const rows = await db
    .select({
      id: financeAttachments.id,
      transactionId: financeAttachments.transactionId,
      fileName: financeAttachments.fileName,
      contentType: financeAttachments.contentType,
      sizeBytes: financeAttachments.sizeBytes,
    })
    .from(financeAttachments)
    .where(
      and(
        eq(financeAttachments.userId, ownerId),
        inArray(financeAttachments.transactionId, transactionIds),
      ),
    )
    .orderBy(asc(financeAttachments.createdAt));
  const byTransaction: Record<
    string,
    Omit<(typeof rows)[number], "transactionId">[]
  > = {};
  for (const { transactionId, ...bill } of rows) {
    if (!transactionId) continue;
    byTransaction[transactionId] ??= [];
    byTransaction[transactionId].push(bill);
  }
  return byTransaction;
}

/** The owner's recurring bills, in the order a new month lists them. */
export async function loadRecurringBills(ownerId: string) {
  return db
    .select()
    .from(financeRecurringBills)
    .where(eq(financeRecurringBills.userId, ownerId))
    .orderBy(
      asc(financeRecurringBills.position),
      asc(financeRecurringBills.id),
    );
}

/** The owner's settlement templates by name, each with its lines in order. */
export async function loadTemplates(ownerId: string) {
  const [templates, items] = await Promise.all([
    db
      .select()
      .from(financeSettlementTemplates)
      .where(eq(financeSettlementTemplates.userId, ownerId))
      .orderBy(asc(financeSettlementTemplates.name)),
    db
      .select()
      .from(financeSettlementTemplateItems)
      .where(eq(financeSettlementTemplateItems.userId, ownerId))
      .orderBy(asc(financeSettlementTemplateItems.position)),
  ]);
  return templates.map((template) => ({
    ...template,
    items: items.filter((item) => item.templateId === template.id),
  }));
}

export type SettlementTemplateData = Awaited<
  ReturnType<typeof loadTemplates>
>[number];

/** One template with its lines; null when it isn't the owner's. */
export async function loadTemplate(ownerId: string, id: string) {
  const [template] = await db
    .select()
    .from(financeSettlementTemplates)
    .where(
      and(
        eq(financeSettlementTemplates.id, id),
        eq(financeSettlementTemplates.userId, ownerId),
      ),
    );
  if (!template) return null;
  const items = await db
    .select()
    .from(financeSettlementTemplateItems)
    .where(eq(financeSettlementTemplateItems.templateId, id))
    .orderBy(asc(financeSettlementTemplateItems.position));
  return { ...template, items };
}

/**
 * A paid line and its transaction are one record: the line shows what the
 * transaction holds now, edited here or on the transactions page.
 */
export function paidLineView(
  item: FinanceSettlementItem,
  t: FinanceTransaction | null,
): FinanceSettlementItem {
  if (!t) return item;
  return {
    ...item,
    // A matched line is named by its plan; the bank's wording is the row's.
    name: item.matchedAt ? item.name : t.description,
    type: t.type,
    accountId: t.accountId,
    targetAccountId: t.type === "transaction" ? null : t.settledAccountId,
    categoryId: t.type === "transaction" ? t.categoryId : null,
    amount: t.amount,
    notes: t.notes,
  };
}

/**
 * One month's settlement with its items in order, each with when it was paid
 * or ticked done (null while pending). Null when the month has not been started.
 */
export async function loadSettlement(ownerId: string, month: string) {
  const [settlement] = await db
    .select()
    .from(financeSettlements)
    .where(
      and(
        eq(financeSettlements.userId, ownerId),
        eq(financeSettlements.month, month),
      ),
    );
  if (!settlement) return null;
  const items = await db
    .select({
      item: financeSettlementItems,
      transaction: financeTransactions,
    })
    .from(financeSettlementItems)
    .leftJoin(
      financeTransactions,
      eq(financeTransactions.id, financeSettlementItems.transactionId),
    )
    .where(
      and(
        eq(financeSettlementItems.settlementId, settlement.id),
        eq(financeSettlementItems.userId, ownerId),
      ),
    )
    .orderBy(
      asc(financeSettlementItems.position),
      asc(financeSettlementItems.createdAt),
    );
  return {
    settlement,
    items: items.map(({ item, transaction: t }) => ({
      item: paidLineView(item, t),
      // A line ticked without a transaction was done when it was ticked.
      paidAt: t?.occurredAt ?? item.doneAt,
    })),
  };
}

export type SettlementData = NonNullable<
  Awaited<ReturnType<typeof loadSettlement>>
>;

/** Months that have a settlement, newest first, for the month picker. */
export async function listSettlementMonths(ownerId: string) {
  const rows = await db
    .select({ month: financeSettlements.month })
    .from(financeSettlements)
    .where(eq(financeSettlements.userId, ownerId))
    .orderBy(desc(financeSettlements.month));
  return rows.map((row) => row.month);
}
