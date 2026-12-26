import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteTransaction,
  saveTransaction,
  setTransactionStatus,
  setTransactionsStatus,
} from "@/app/app/finance/actions";
import { fixStatementEntry } from "@/app/app/finance/automation/statement-actions";
import { saveTransactionSheet } from "@/app/app/finance/batch-actions";
import {
  paySettlementItem,
  undoSettlementItem,
} from "@/app/app/finance/settlement-actions";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeCategories,
  financeSettlementItems,
  financeSettlements,
  financeStatementLines,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newFinanceAccountId,
  newFinanceSettlementId,
  newFinanceSettlementItemId,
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
async function fresh() {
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
}
beforeEach(fresh);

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

describe("undoing what a check gave up", () => {
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(values)) data.set(key, value);
    return data;
  };
  const state = async () => ({
    balance: await balance(),
    checks: (await checks()).map((c) => [
      c.id,
      c.direction,
      c.amount,
      c.categoryId,
      c.description,
      c.occurredAt.getTime(),
      c.createdAt.getTime(),
    ]),
  });

  it("brings back a check that was used up, as it was", async () => {
    await covered();
    const id = await waiting("2026-10-04", -30_000);
    const before = await state();
    for (let round = 0; round < 2; round++) {
      await as(() => setTransactionStatus(id, "confirmed"));
      expect(await checks()).toEqual([]);
      expect(await balance()).toBe(70_000);
      await as(() => setTransactionStatus(id, "needs_review"));
      expect(await state()).toEqual(before);
    }
    await as(() => setTransactionStatus(id, "confirmed"));
    await as(() => deleteTransaction(id));
    expect(await state()).toEqual(before);
  });

  it("undoes two lines that shared a check, in either order", async () => {
    await covered();
    const one = await waiting("2026-10-04", -10_000);
    const two = await waiting("2026-10-05", -20_000);
    const before = await state();
    await as(() => setTransactionsStatus([one, two], "confirmed"));
    expect(await checks()).toEqual([]);
    await as(() => setTransactionStatus(one, "ignored"));
    expect(await checks()).toMatchObject([{ amount: 10_000 }]);
    await as(() => setTransactionStatus(two, "ignored"));
    expect(await state()).toEqual(before);
  });

  it("undoes one that fixed a check typed wrong", async () => {
    await statement(100_400);
    await setBalance(100_400);
    await check("2026-10-07", 100_800);
    await setBalance(100_400);
    const id = await waiting("2026-10-23", 400);
    const before = await state();
    await as(() => setTransactionStatus(id, "confirmed"));
    await as(() => setTransactionStatus(id, "needs_review"));
    expect(await state()).toEqual(before);
  });

  it("leaves a check alone when a row no check counted is reopened", async () => {
    await statement(90_000);
    await setBalance(100_000);
    await check("2026-10-07", 100_000);
    const id = await waiting("2026-10-04", -10_000);
    // Recorded wrong by the check's own day, so the line puts it right.
    await as(() => setTransactionStatus(id, "confirmed"));
    const after = await balance();
    await as(() => setTransactionStatus(id, "needs_review"));
    expect(await balance()).toBe(100_000);
    await as(() => setTransactionStatus(id, "confirmed"));
    expect(await balance()).toBe(after);
  });

  it("does not bring back a check the owner deleted", async () => {
    const { checkId } = await covered();
    const id = await waiting("2026-10-04", -10_000);
    await line("2026-10-04", -20_000, null);
    await as(() => setTransactionStatus(id, "confirmed"));
    await as(() => deleteTransaction(checkId));
    await as(() => setTransactionStatus(id, "needs_review"));
    expect(await checks()).toEqual([]);
    expect(await balance()).toBe(100_000);
  });

  it("goes back when a settlement's payment is undone", async () => {
    await covered();
    const id = await waiting("2026-10-04", -30_000);
    const before = await state();
    const categoryId = randomUUID();
    await db.insert(financeCategories).values({
      id: categoryId,
      userId: person.id,
      kind: "expense",
      name: "Rent",
    });
    const settlementId = newFinanceSettlementId();
    const itemId = newFinanceSettlementItemId();
    await db.insert(financeSettlements).values({
      id: settlementId,
      userId: person.id,
      month: "2026-10",
      periodStart: at("2026-10-01"),
    });
    await db.insert(financeSettlementItems).values({
      id: itemId,
      settlementId,
      userId: person.id,
      name: "Sample payment",
      type: "transaction",
      accountId,
      categoryId,
      amount: 30_000,
      payAt: at("2026-10-04"),
    });
    const paid = await as(() =>
      paySettlementItem(itemId, undefined, undefined, { transactionId: id }),
    );
    expect(paid).toMatchObject({ ok: true });
    expect(await checks()).toEqual([]);
    expect(await balance()).toBe(70_000);
    expect(await as(() => undoSettlementItem(itemId))).toEqual({ ok: true });
    expect(await state()).toEqual(before);
  });

  it("ends the same whether edited in the form or on the sheet", async () => {
    const ends = [];
    for (const way of ["form", "sheet"] as const) {
      if (way === "sheet") await fresh();
      // 300.00 was missing; the line says 250.00 and another 50.00 is open.
      await covered();
      const id = await waiting("2026-10-04", -25_000);
      await line("2026-10-04", -5_000, null);
      await as(() => setTransactionStatus(id, "confirmed"));
      expect(await checks()).toMatchObject([{ amount: 5_000 }]);
      const result =
        way === "form"
          ? await as(() =>
              saveTransaction(
                form({
                  id,
                  type: "transaction",
                  direction: "debit",
                  amount: "300",
                  occurredAt: "2026-10-04T12:00",
                  description: "Sample",
                  accountId,
                  scope: "personal",
                }),
              ),
            )
          : await as(() =>
              saveTransactionSheet(
                [
                  {
                    key: 1,
                    id,
                    row: {
                      date: "2026-10-04",
                      description: "Sample",
                      accountId,
                      settledAccountId: null,
                      type: "transaction",
                      direction: "debit",
                      amount: 30_000,
                      currency: "INR",
                      categoryId: null,
                      counterparty: null,
                      notes: null,
                    },
                  },
                ],
                [],
              ),
            );
      expect(result).toMatchObject({ ok: true });
      ends.push([await balance(), (await checks()).length]);
    }
    expect(ends).toEqual([
      [70_000, 0],
      [70_000, 0],
    ]);
  });
});

describe("the order lines are confirmed in", () => {
  // The check of the 7th is out by 100.00: money that moved before it.
  it.each([
    ["one before the check, one after", [["2026-10-20", -5_000]]],
    ["two before it, and it counts one", [["2026-10-03", -5_000]]],
    [
      "money in, too",
      [
        ["2026-10-05", 2_000],
        ["2026-10-21", -7_000],
      ],
    ],
  ] as [string, [string, number][]][])(
    "doesn't matter: %s",
    async (_, more) => {
      const lines: [string, number][] = [["2026-10-04", -10_000], ...more];
      const bank = 100_000 + lines.reduce((sum, [, amount]) => sum + amount, 0);
      const orders = [lines, [...lines].reverse()];
      for (const order of orders) {
        await fresh();
        await statement(bank);
        await setBalance(90_000);
        await check("2026-10-07", -10_000);
        const ids: string[] = [];
        for (const [day, amount] of order) ids.push(await waiting(day, amount));
        for (const id of ids) {
          await as(() => setTransactionStatus(id, "confirmed"));
        }
        expect(await balance()).toBe(bank);
        expect(await checks()).toEqual([]);
        for (const id of ids) {
          await as(() => setTransactionStatus(id, "needs_review"));
        }
        expect(await balance()).toBe(90_000);
        expect(await checks()).toMatchObject([{ amount: 10_000 }]);
      }
    },
  );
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
