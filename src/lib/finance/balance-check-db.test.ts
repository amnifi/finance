import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteTransaction,
  setTransactionStatus,
  setTransactionsStatus,
} from "@/app/app/finance/actions";
import { fixStatementEntry } from "@/app/app/finance/mail/statement-actions";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeCategories,
  financeStatementLines,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newFinanceAccountId,
  newFinanceStatementId,
  newFinanceStatementLineId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { runTool } from "./assistant-tools";
import { loadCoverView } from "./balance-check";
import { getStatement } from "./statement-queries";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

type Person = Parameters<typeof actAs>[0];
let person: Person;
let accountId: string;
let statementId: string;
const at = (day: string) => new Date(`${day}T06:30:00Z`);

/**
 * October at the bank: opens at 1,000.00, and closes at `closing`. The books
 * start empty; `balance` is set by hand to what the rows seeded add up to.
 */
beforeEach(async () => {
  const id = randomUUID();
  [person] = (await db
    .insert(user)
    .values({ id, name: "Asha Sample", email: `${id}@example.com` })
    .returning()) as Person[];
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  accountId = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id: accountId,
    userId: id,
    type: "savings",
    name: "Sample savings",
    balance: 0,
    createdAt: at("2026-10-01"),
  });
  statementId = newFinanceStatementId();
});

async function statement(closing: number) {
  await db.insert(financeStatements).values({
    id: statementId,
    userId: person.id,
    gmailMessageId: statementId,
    partId: "1",
    fileName: "s.pdf",
    receivedAt: at("2026-11-01"),
    status: "checked",
    accountId,
    periodStart: "2026-10-01",
    periodEnd: "2026-10-31",
    opening: 100_000,
    closing,
  });
}
async function row(
  day: string,
  signed: number,
  values: Partial<typeof financeTransactions.$inferInsert> = {},
) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: person.id,
    accountId,
    direction: signed < 0 ? "debit" : "credit",
    amount: Math.abs(signed),
    occurredAt: at(day),
    createdAt: at(day),
    description: "Sample",
    ...values,
  });
  return id;
}
let position = 0;
async function line(day: string, signed: number, transactionId: string | null) {
  const id = newFinanceStatementLineId();
  await db.insert(financeStatementLines).values({
    id,
    statementId,
    userId: person.id,
    position: position++,
    day,
    description: "SAMPLE LINE",
    direction: signed < 0 ? "debit" : "credit",
    amount: Math.abs(signed),
    outcome: "added",
    transactionId,
  });
  return id;
}
/** A line and the waiting row it was added as. */
async function waiting(day: string, signed: number) {
  const id = await row(day, signed, {
    status: "needs_review",
    source: "statement",
    createdAt: at("2026-11-02"),
  });
  await line(day, signed, id);
  return id;
}
const setBalance = (balance: number) =>
  db
    .update(financeAccounts)
    .set({ balance })
    .where(eq(financeAccounts.id, accountId));
const balance = async () =>
  (
    await db
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.id, accountId))
  )[0].balance;
const checks = () =>
  db
    .select()
    .from(financeTransactions)
    .where(
      and(
        eq(financeTransactions.userId, person.id),
        eq(financeTransactions.balanceCheck, true),
      ),
    )
    .orderBy(asc(financeTransactions.occurredAt));
const check = (day: string, signed: number) =>
  row(day, signed, {
    balanceCheck: true,
    description:
      signed < 0
        ? "Balance check: spending not recorded"
        : "Balance check: money not recorded",
  });
const as = <T>(run: () => Promise<T>) => actAs(person, run);
const off = async () => {
  const [s] = (await loadCoverView(db, person.id, accountId))?.statements ?? [];
  return s.books - s.bank;
};

/**
 * 300.00 was spent on the 4th and never written down; the check of the 7th
 * booked it as missing.
 */
async function covered() {
  await statement(70_000);
  await setBalance(70_000);
  const checkId = await check("2026-10-07", -30_000);
  return { checkId };
}

describe("confirming a line a balance check already counted", () => {
  it("shrinks the check and leaves the balance", async () => {
    await covered();
    await line("2026-10-04", -20_000, null);
    const id = await waiting("2026-10-04", -10_000);
    expect(await off()).toBe(0);
    expect(await as(() => setTransactionStatus(id, "confirmed"))).toEqual({
      ok: true,
    });
    expect(await balance()).toBe(70_000);
    expect(await off()).toBe(0);
    expect(await checks()).toMatchObject([{ amount: 20_000 }]);
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, person.id),
          eq(auditLogs.action, "finance.balance_check.adjusted"),
        ),
      );
    expect(log.metadata).toEqual({ becauseOf: id });
  });

  it("removes a check with nothing left, line by line in one go", async () => {
    await covered();
    const ids = [
      await waiting("2026-10-04", -40_000),
      await waiting("2026-10-05", 10_000),
    ];
    const result = await as(() => setTransactionsStatus(ids, "confirmed"));
    expect(result.ok).toBe(true);
    expect(await checks()).toEqual([]);
    expect(await balance()).toBe(70_000);
    expect(await off()).toBe(0);
  });

  it("turns a check round when more was missing than it booked", async () => {
    await covered();
    const id = await waiting("2026-10-04", -40_000);
    await line("2026-10-05", 10_000, null);
    await as(() => setTransactionStatus(id, "confirmed"));
    expect(await checks()).toMatchObject([
      {
        amount: 10_000,
        direction: "credit",
        categoryId: null,
        description: "Balance check: money not recorded",
      },
    ]);
    expect(await balance()).toBe(70_000);
  });

  it("puts it back when the row is reopened", async () => {
    await covered();
    const id = await waiting("2026-10-04", -10_000);
    await line("2026-10-04", -20_000, null);
    await as(() => setTransactionStatus(id, "confirmed"));
    await as(() => setTransactionStatus(id, "needs_review"));
    expect(await checks()).toMatchObject([{ amount: 30_000 }]);
    expect(await balance()).toBe(70_000);
  });

  it("corrects a check that was typed wrong, for lines after it", async () => {
    // The check found 4.00 too much; two credits of 2.00 came later.
    await statement(100_400);
    await setBalance(100_400);
    await check("2026-10-07", 100_400);
    const ids = [
      await waiting("2026-10-23", 200),
      await waiting("2026-10-23", 200),
    ];
    for (const id of ids) {
      await as(() => setTransactionStatus(id, "confirmed"));
    }
    expect(await checks()).toMatchObject([{ amount: 100_000 }]);
    expect(await balance()).toBe(100_400);
    expect(await off()).toBe(0);
  });
});

describe("money no check counted", () => {
  it("moves the balance to the bank's", async () => {
    await statement(90_000);
    await setBalance(100_000);
    await check("2026-10-07", 100_000);
    const id = await waiting("2026-10-20", -10_000);
    expect(await off()).toBe(10_000);
    await as(() => setTransactionStatus(id, "confirmed"));
    expect(await checks()).toMatchObject([{ amount: 100_000 }]);
    expect(await balance()).toBe(90_000);
    expect(await off()).toBe(0);
  });

  it("leaves checks alone for a row that isn't from a statement", async () => {
    await covered();
    const id = await row("2026-10-04", -10_000, {
      status: "needs_review",
      source: "gmail",
    });
    await as(() => setTransactionStatus(id, "confirmed"));
    expect(await checks()).toMatchObject([{ amount: 30_000 }]);
    expect(await balance()).toBe(60_000);
  });
});

describe("fixing an entry", () => {
  it("corrects it out of the check that made up for it", async () => {
    // Written down as 259.00 on the 4th, really 295.00; the check took 36.00.
    await statement(70_500);
    await setBalance(70_500);
    const entry = await row("2026-10-04", -25_900);
    await check("2026-10-07", -3_600);
    const lineId = await line("2026-10-04", -29_500, null);
    const shown = await getStatement(person.id, statementId);
    expect(shown?.booksOnly[0].suggestion?.actions).toEqual(["correct"]);
    const result = await as(() =>
      fixStatementEntry({
        statementId,
        transactionId: entry,
        action: "correct",
        lineIds: [lineId],
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(await checks()).toEqual([]);
    expect(await balance()).toBe(70_500);
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, person.id),
          eq(auditLogs.action, "finance.statement_entry.fixed"),
        ),
      );
    expect(log.metadata).toMatchObject({ changed: ["amount"] });
    expect(JSON.stringify(log.metadata)).not.toContain("29500");
  });

  it("deletes one through the tool, and only from the statement's list", async () => {
    // 50.00 never happened; the check found the same 50.00 again.
    await statement(100_000);
    await setBalance(100_000);
    const entry = await row("2026-10-04", -5_000);
    await check("2026-10-07", 5_000);
    const tool = (name: string, input: Record<string, unknown>) =>
      as(() => runTool(name, input, { ownerId: person.id }));
    const read = JSON.parse(
      (await tool("get_statement", { id: statementId })).content,
    );
    expect(read.balance).toEqual({
      day: "2026-10-31",
      books: 1000,
      bank: 1000,
      booksLessBank: 0,
    });
    const target = { statementId, action: "delete" };
    const other = await waiting("2026-10-20", -100);
    expect(
      (await tool("fix_statement_entry", { ...target, transactionId: other }))
        .error,
    ).toBe(true);
    const done = await tool("fix_statement_entry", {
      ...target,
      transactionId: entry,
    });
    expect(done.error).toBeFalsy();
    expect(await checks()).toEqual([]);
    expect(await balance()).toBe(100_000);
  });

  it("deleting elsewhere still just puts the balance back", async () => {
    await statement(100_000);
    await setBalance(100_000);
    const entry = await row("2026-10-04", -5_000);
    await check("2026-10-07", 5_000);
    await as(() => deleteTransaction(entry));
    expect(await checks()).toMatchObject([{ amount: 5_000 }]);
    expect(await balance()).toBe(105_000);
  });
});

it("shows no books for a card", async () => {
  await db
    .update(financeAccounts)
    .set({ type: "credit_card" })
    .where(eq(financeAccounts.id, accountId));
  await statement(100_000);
  expect((await getStatement(person.id, statementId))?.balance).toBeNull();
});

it("files money missing as spending when a check turns round", async () => {
  await statement(80_000);
  await setBalance(80_000);
  await check("2026-10-07", 80_000 - 100_000 + 30_000);
  const id = await waiting("2026-10-04", 30_000);
  await line("2026-10-04", -50_000, null);
  await as(() => setTransactionStatus(id, "confirmed"));
  const [left] = await checks();
  expect(left).toMatchObject({ direction: "debit", amount: 20_000 });
  const [category] = await db
    .select()
    .from(financeCategories)
    .where(eq(financeCategories.id, left.categoryId as string));
  expect(category.name).toBe("Unaccounted spending");
});
