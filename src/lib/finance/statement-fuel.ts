import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { db } from "@/lib/db";
import {
  type FinanceStatementLine,
  financeAccounts,
  financeCategories,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { financeDayKey } from "./model";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type FuelPair = {
  lineId: string;
  statementTransactionId: string;
  amount: number;
  difference: number;
  posted: boolean;
  version: string;
  waiver: { lineId: string; amount: number } | null;
};

// Alert and PDF descriptions often have different prefixes and a city
// appended directly to the merchant. Require a substantial shared prefix.
function merchant(text: string) {
  return text
    .toLowerCase()
    .replace(/^.*?\b(?:spent at|purchase at|payment to)\s+|^\s*emi\s+/i, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Read-only, including on old checked statements. Never changes import matching. */
export async function fuelPairs(
  connection: typeof db | Tx,
  ownerId: string,
  books: string[],
  lines: FinanceStatementLine[],
) {
  const result = new Map<string, FuelPair>();
  const purchases = lines.filter(
    (l) =>
      (l.outcome === "added" || l.outcome === "matched") &&
      l.transactionId &&
      l.direction === "debit",
  );
  if (!books.length || !purchases.length) return result;
  const t = financeTransactions;
  const rows = await connection
    .select({
      id: t.id,
      account: t.accountId,
      amount: t.amount,
      occurredAt: t.occurredAt,
      description: t.description,
      counterparty: t.counterparty,
      source: t.source,
      status: t.status,
      updatedAt: t.updatedAt,
    })
    .from(t)
    .innerJoin(financeAccounts, eq(t.accountId, financeAccounts.id))
    .innerJoin(financeCategories, eq(t.categoryId, financeCategories.id))
    .where(
      and(
        eq(t.userId, ownerId),
        eq(financeAccounts.userId, ownerId),
        inArray(t.id, [
          ...books,
          ...purchases.flatMap((l) => l.transactionId ?? []),
        ]),
        eq(financeAccounts.type, "credit_card"),
        sql`lower(trim(${financeCategories.name})) = 'fuel'`,
        eq(t.direction, "debit"),
        eq(t.currency, "INR"),
        eq(t.type, "transaction"),
        isNull(t.settledAccountId),
        isNull(t.mergedInto),
        eq(t.balanceCheck, false),
        inArray(t.status, ["confirmed", "needs_review"]),
      ),
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const candidates = books.flatMap((id) => {
    const alert = byId.get(id);
    if (alert?.source !== "gmail" || alert.status !== "confirmed") return [];
    const day = financeDayKey(alert.occurredAt);
    const name = merchant(alert.counterparty?.trim() || alert.description);
    if (name.length < 8) return [];
    return purchases.flatMap((line) => {
      const charge = byId.get(line.transactionId ?? "");
      const difference = line.amount - alert.amount;
      if (
        charge?.source !== "statement" ||
        charge.account !== alert.account ||
        charge.amount !== line.amount ||
        line.day !== day ||
        financeDayKey(charge.occurredAt) !== day ||
        difference <= 0 ||
        difference * 50 > alert.amount
      )
        return [];
      const printed = merchant(line.description);
      if (
        printed.length < 8 ||
        !(printed.startsWith(name) || name.startsWith(printed))
      )
        return [];
      return [{ alert, charge, line, difference }];
    });
  });
  for (const { alert, charge, line, difference } of candidates) {
    if (
      candidates.some(
        (c) =>
          (c.alert === alert || c.charge === charge) &&
          (c.alert !== alert || c.line !== line),
      )
    )
      continue;
    // A credit is context only. Never count it toward the match or consume it.
    const credits = lines.filter(
      (l) =>
        l.day === line.day &&
        l.direction === "credit" &&
        l.amount <= difference &&
        /\b(?:petro(?:l)?|fuel)\s+surcharge\s+waiver\b/i.test(l.description),
    );
    const waiver =
      credits.length === 1 &&
      candidates.filter((c) => c.line.day === line.day).length === 1
        ? credits[0]
        : null;
    result.set(alert.id, {
      lineId: line.id,
      statementTransactionId: charge.id,
      amount: charge.amount,
      difference,
      posted: charge.status === "confirmed",
      version: createHash("sha256")
        .update(JSON.stringify([alert, charge, line.id, line.description]))
        .digest("hex"),
      waiver: waiver ? { lineId: waiver.id, amount: waiver.amount } : null,
    });
  }
  return result;
}
