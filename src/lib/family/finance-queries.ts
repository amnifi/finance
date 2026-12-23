import { and, desc, eq, gte, ilike, lt, or, type SQL, sql } from "drizzle-orm";
import { alias, type SelectedFields } from "drizzle-orm/pg-core";
import type { ActionResult } from "@/lib/actions";
import { requireApp } from "@/lib/app-access";
import { db } from "@/lib/db";
import { member, user } from "@/lib/db/schema/auth";
import {
  type FinanceAccountShareLevel,
  type FinanceAccountType,
  financeAccountShare,
  financeAccounts,
  financeCategories,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { parseDay } from "@/lib/finance/cycle";
import {
  FINANCE_TIME_ZONE,
  financeDayKey,
  nextMonth,
  parseMonth,
} from "@/lib/finance/model";
import { wallClockToUtc } from "@/lib/wall-clock";
import { type FamilyCaller, familyIdOf } from "./access";
import { familySharingState, sharingOffMessage } from "./sharing";

/**
 * The only place Family spending is read. Every function takes the verified
 * caller and decides for itself, on every call, whether they may read: they
 * need the Finance app and a current seat in a family, and a row is visible
 * only if it is confirmed, marked Family for that very family, ordinary
 * spending, and its ledger owner is still in that family. Nothing here trusts
 * a family id from outside; it is read from the caller's own membership.
 *
 * Each read returns an explicit projection, never a stored row, so a column
 * added to a transaction later cannot reach another person by accident. What
 * is never projected: bank references, notes, bills, payment methods,
 * bank-reported balances, transfer legs, mail ids, and the owner's category
 * ids (only the category's name, so nobody learns another person's catalog).
 * Amounts are rupees, as the Finance tools speak them.
 */

export const NOT_IN_FAMILY_READ = "You aren't in a family.";
const NOT_FOUND = "That transaction wasn't found.";

export const FAMILY_PAGE_SIZE = 50;
const FAMILY_PAGE_MAX = 100;
const SEARCH_MAX = 100;

export type PersonRef = { id: string; name: string };

/** The account a spend was on, as far as this viewer may know it. */
export type FamilyAccountSummary =
  | { id: string; name: string; masked: false }
  | { id: null; name: string; masked: true };

export type FamilyTransaction = {
  id: string;
  /** `YYYY-MM-DD` in the finance time zone. */
  date: string;
  /** Rupees. */
  amount: number;
  description: string;
  /** Who spent it: the member who submitted it, else the ledger owner. */
  spender: PersonRef;
  /** The owner's category name, or "Uncategorised"; never an id. */
  categoryLabel: string;
  account: FamilyAccountSummary;
};

export type FamilyTransactionPage = {
  items: FamilyTransaction[];
  /** Pass back as `cursor` for the next page; null on the last. */
  nextCursor: string | null;
};

const UNCATEGORISED = "Uncategorised";

const owner = alias(user, "family_owner");
const spender = alias(user, "family_spender");
const ownerSeat = alias(member, "family_owner_seat");
const myGrant = alias(financeAccountShare, "family_my_grant");

/**
 * The family the caller may read, or why not. Finance access is checked first
 * (and a refusal audited by `requireApp`); then membership, read fresh; then
 * the sharing switches: with either off nothing is readable, though every
 * mark and grant is kept.
 */
async function readableFamily(
  caller: FamilyCaller,
  action: string,
): Promise<{ familyId: string } | { error: string; off: boolean }> {
  if (!(await requireApp(caller, "finance", action))) {
    return { error: NOT_IN_FAMILY_READ, off: false };
  }
  const familyId = await familyIdOf(caller.id);
  if (!familyId) return { error: NOT_IN_FAMILY_READ, off: false };
  const state = await familySharingState(familyId);
  if (!state.enabled) return { error: sharingOffMessage(state), off: true };
  return { familyId };
}

/** Every row a family member may see, before any filter of their own. */
function visibleTo(familyId: string): SQL {
  const t = financeTransactions;
  return and(
    eq(t.scope, "family"),
    eq(t.sharedFamilyId, familyId),
    eq(t.status, "confirmed"),
    eq(t.type, "transaction"),
    eq(t.direction, "debit"),
    // A balance check's reconciliation row is never spending to share.
    eq(t.balanceCheck, false),
    // The owner must still be in that family: someone who left takes their
    // shared rows out of everyone else's book, and a row that stayed bound
    // to an old family never shows in the new one.
    eq(ownerSeat.organizationId, familyId),
  ) as SQL;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "Family";
}

/** The columns of a Family row, with the account masked unless granted. */
function projection(callerId: string) {
  const t = financeTransactions;
  const seen = or(
    eq(t.userId, callerId),
    sql`${myGrant.granteeId} is not null`,
  );
  return {
    id: t.id,
    occurredAt: t.occurredAt,
    amount: t.amount,
    description: t.description,
    ownerId: t.userId,
    ownerName: owner.name,
    spenderId: spender.id,
    spenderName: spender.name,
    categoryName: financeCategories.name,
    accountId: sql<
      string | null
    >`case when ${seen} then ${financeAccounts.id} end`,
    accountName: sql<
      string | null
    >`case when ${seen} then ${financeAccounts.name} end`,
  };
}

type ProjectedRow = {
  id: string;
  occurredAt: Date;
  amount: number;
  description: string;
  ownerName: string;
  spenderId: string | null;
  spenderName: string | null;
  ownerId: string;
  categoryName: string | null;
  accountId: string | null;
  accountName: string | null;
};

function shape(row: ProjectedRow): FamilyTransaction {
  return {
    id: row.id,
    date: financeDayKey(row.occurredAt),
    amount: row.amount / 100,
    description: row.description,
    spender:
      row.spenderId && row.spenderName
        ? { id: row.spenderId, name: row.spenderName }
        : { id: row.ownerId, name: row.ownerName },
    categoryLabel: row.categoryName ?? UNCATEGORISED,
    account:
      row.accountId && row.accountName
        ? { id: row.accountId, name: row.accountName, masked: false }
        : {
            id: null,
            name: `${firstName(row.ownerName)}'s account`,
            masked: true,
          },
  };
}

/** The joins every Family read shares, applied to a select of `columns`. */
function fromVisible(columns: SelectedFields, callerId: string) {
  const t = financeTransactions;
  return db
    .select(columns)
    .from(t)
    .innerJoin(ownerSeat, eq(ownerSeat.userId, t.userId))
    .innerJoin(owner, eq(owner.id, t.userId))
    .leftJoin(spender, eq(spender.id, t.spentByUserId))
    .leftJoin(financeCategories, eq(financeCategories.id, t.categoryId))
    .leftJoin(financeAccounts, eq(financeAccounts.id, t.accountId))
    .leftJoin(
      myGrant,
      and(eq(myGrant.accountId, t.accountId), eq(myGrant.granteeId, callerId)),
    );
}

export type FamilyTransactionFilters = {
  /** `YYYY-MM-DD`, inclusive. */
  from?: string;
  /** `YYYY-MM-DD`, inclusive. */
  to?: string;
  /** Spender: a member's id. */
  memberId?: string;
  /** The owner's category name, exactly as projected. */
  categoryLabel?: string;
  /** Part of the description. */
  search?: string;
  cursor?: string | null;
  limit?: number;
};

function dayBound(day: string): Date | null {
  if (!parseDay(day)) return null;
  return wallClockToUtc(`${day}T00:00`, FINANCE_TIME_ZONE) as Date | null;
}

function nextDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** `occurredAt` and id of the last row of a page, to resume after it. */
function encodeCursor(row: { occurredAt: Date; id: string }): string {
  return `${row.occurredAt.toISOString()}|${row.id}`;
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [iso, id] = cursor.split("|");
  const at = new Date(iso ?? "");
  return id && !Number.isNaN(at.getTime()) ? { at, id } : null;
}

/**
 * The Family book: confirmed family spending, newest first, one page at a
 * time. Filters narrow what the caller may already see; none widens it.
 */
export async function listFamilyTransactions(
  caller: FamilyCaller,
  filters: FamilyTransactionFilters = {},
): Promise<ActionResult<FamilyTransactionPage>> {
  const readable = await readableFamily(caller, "family.finance.list");
  if (!("familyId" in readable)) {
    return {
      ok: false,
      error: readable.off ? readable.error : NOT_IN_FAMILY_READ,
    };
  }
  const { familyId } = readable;

  const t = financeTransactions;
  const conditions: (SQL | undefined)[] = [visibleTo(familyId)];
  if (filters.from) {
    const start = dayBound(filters.from);
    if (!start) return { ok: false, error: "Use YYYY-MM-DD for the start." };
    conditions.push(gte(t.occurredAt, start));
  }
  if (filters.to) {
    // Validated before `nextDay` does date arithmetic: `2026-13-01` is not a
    // day and would throw out of `toISOString()`.
    const end = parseDay(filters.to) ? dayBound(nextDay(filters.to)) : null;
    if (!end) return { ok: false, error: "Use YYYY-MM-DD for the end." };
    conditions.push(lt(t.occurredAt, end));
  }
  if (filters.memberId) {
    conditions.push(
      sql`coalesce(${t.spentByUserId}, ${t.userId}) = ${filters.memberId}`,
    );
  }
  if (filters.categoryLabel) {
    conditions.push(
      filters.categoryLabel === UNCATEGORISED
        ? sql`${financeCategories.name} is null`
        : eq(financeCategories.name, filters.categoryLabel),
    );
  }
  const search = filters.search?.trim().slice(0, SEARCH_MAX);
  if (search) {
    conditions.push(
      ilike(t.description, `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`),
    );
  }
  if (filters.cursor) {
    const after = decodeCursor(filters.cursor);
    if (!after) return { ok: false, error: "That page link is not valid." };
    conditions.push(
      or(
        lt(t.occurredAt, after.at),
        and(eq(t.occurredAt, after.at), lt(t.id, after.id)),
      ),
    );
  }

  const limit = Math.min(
    Math.max(Math.trunc(filters.limit ?? FAMILY_PAGE_SIZE), 1),
    FAMILY_PAGE_MAX,
  );
  const rows = (await fromVisible(projection(caller.id), caller.id)
    .where(and(...conditions))
    .orderBy(desc(t.occurredAt), desc(t.id))
    .limit(limit + 1)) as ProjectedRow[];
  const page = rows.slice(0, limit);
  return {
    ok: true,
    data: {
      items: page.map(shape),
      nextCursor:
        rows.length > limit ? encodeCursor(page[page.length - 1]) : null,
    },
  };
}

/**
 * One Family transaction by id. A row the caller may not read, one that does
 * not exist and one in another family all answer the same "not found", so
 * guessing ids teaches nothing.
 */
export async function getFamilyTransaction(
  caller: FamilyCaller,
  id: string,
): Promise<ActionResult<FamilyTransaction>> {
  const readable = await readableFamily(caller, "family.finance.get");
  if (!("familyId" in readable)) {
    return { ok: false, error: readable.off ? readable.error : NOT_FOUND };
  }
  const { familyId } = readable;
  const [row] = (await fromVisible(projection(caller.id), caller.id)
    .where(and(visibleTo(familyId), eq(financeTransactions.id, id)))
    .limit(1)) as ProjectedRow[];
  return row ? { ok: true, data: shape(row) } : { ok: false, error: NOT_FOUND };
}

export type FamilyTotals = {
  month: string;
  /** Rupees. */
  total: number;
  byPerson: { person: PersonRef; total: number; count: number }[];
  byCategory: { label: string; total: number; count: number }[];
};

/**
 * What the family spent in one month (`YYYY-MM`, finance time zone), by who
 * spent it and by category name. Confirmed Family spending only: a pending
 * submission never counts until its owner approves it.
 */
export async function familyTotals(
  caller: FamilyCaller,
  options: { month: string },
): Promise<ActionResult<FamilyTotals>> {
  const month = parseMonth(options.month);
  if (!month) return { ok: false, error: "Use YYYY-MM for the month." };
  const readable = await readableFamily(caller, "family.finance.totals");
  if (!("familyId" in readable)) {
    return {
      ok: false,
      error: readable.off ? readable.error : NOT_IN_FAMILY_READ,
    };
  }
  const { familyId } = readable;

  const t = financeTransactions;
  const where = and(
    visibleTo(familyId),
    gte(t.occurredAt, dayBound(`${month}-01`) as Date),
    lt(t.occurredAt, dayBound(`${nextMonth(month)}-01`) as Date),
  );
  const sum = sql<number>`coalesce(sum(${t.amount}), 0)`.mapWith(Number);
  const count = sql<number>`count(*)`.mapWith(Number);
  const whoId = sql<string>`coalesce(${spender.id}, ${owner.id})`;
  const whoName = sql<string>`coalesce(${spender.name}, ${owner.name})`;
  const label = sql<string>`coalesce(${financeCategories.name}, ${sql.raw(`'${UNCATEGORISED}'`)})`;

  const [people, categories] = (await Promise.all([
    fromVisible({ id: whoId, name: whoName, total: sum, count }, caller.id)
      .where(where)
      .groupBy(whoId, whoName)
      .orderBy(desc(sum)),
    fromVisible({ label, total: sum, count }, caller.id)
      .where(where)
      .groupBy(label)
      .orderBy(desc(sum)),
  ])) as [
    { id: string; name: string; total: number; count: number }[],
    { label: string; total: number; count: number }[],
  ];
  return {
    ok: true,
    data: {
      month,
      total: people.reduce((all, p) => all + p.total, 0) / 100,
      byPerson: people.map((p) => ({
        person: { id: p.id, name: p.name },
        total: p.total / 100,
        count: p.count,
      })),
      byCategory: categories.map((c) => ({
        label: c.label,
        total: c.total / 100,
        count: c.count,
      })),
    },
  };
}

export type SharedAccount = {
  accountId: string;
  name: string;
  kind: FinanceAccountType;
  owner: PersonRef;
  level: FinanceAccountShareLevel;
  /** Rupees; present only when the owner switched the balance on for you. */
  balance: number | null;
};

/**
 * The accounts other members have shared with the caller: only those with a
 * current grant, only from owners still in the family. The stored balance is
 * what every posting maintains; it is returned only where the grant has
 * `showBalance`, so it is never a column of anything else here.
 */
export async function listSharedAccounts(
  caller: FamilyCaller,
): Promise<ActionResult<SharedAccount[]>> {
  const readable = await readableFamily(caller, "family.finance.accounts");
  if (!("familyId" in readable)) {
    return {
      ok: false,
      error: readable.off ? readable.error : NOT_IN_FAMILY_READ,
    };
  }
  const { familyId } = readable;

  const s = financeAccountShare;
  const rows = await db
    .select({
      accountId: financeAccounts.id,
      name: financeAccounts.name,
      kind: financeAccounts.type,
      ownerId: owner.id,
      ownerName: owner.name,
      level: s.level,
      balance: sql<
        number | null
      >`case when ${s.showBalance} then ${financeAccounts.balance} end`.mapWith(
        (value) => (value == null ? null : Number(value)),
      ),
    })
    .from(s)
    .innerJoin(financeAccounts, eq(financeAccounts.id, s.accountId))
    .innerJoin(owner, eq(owner.id, financeAccounts.userId))
    .innerJoin(
      ownerSeat,
      and(
        eq(ownerSeat.userId, financeAccounts.userId),
        eq(ownerSeat.organizationId, familyId),
      ),
    )
    .where(and(eq(s.granteeId, caller.id), eq(s.familyId, familyId)))
    .orderBy(owner.name, financeAccounts.name);
  return {
    ok: true,
    data: rows.map((row) => ({
      accountId: row.accountId,
      name: row.name,
      kind: row.kind,
      owner: { id: row.ownerId, name: row.ownerName },
      level: row.level,
      balance: row.balance === null ? null : row.balance / 100,
    })),
  };
}

/** The people in the caller's family, for the filter on the book. */
export async function listFamilyPeople(
  caller: FamilyCaller,
): Promise<ActionResult<PersonRef[]>> {
  const readable = await readableFamily(caller, "family.finance.people");
  if (!("familyId" in readable)) {
    return {
      ok: false,
      error: readable.off ? readable.error : NOT_IN_FAMILY_READ,
    };
  }
  const { familyId } = readable;
  const rows = await db
    .select({ id: user.id, name: user.name })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, familyId))
    .orderBy(user.name);
  return { ok: true, data: rows };
}
