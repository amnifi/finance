import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixStatementEntry } from "@/app/app/finance/automation/statement-actions";
import { actAs } from "@/lib/actions";
import { chat } from "@/lib/ai/chat";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeAttachments,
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
import { toWallClock } from "./model";
import { pairedNote } from "./settlement-match";
import { recheckStatement } from "./statement-importer";
import { getStatement, listStatements } from "./statement-queries";

vi.mock("@/lib/ai/chat", async (original) => ({
  ...(await original<typeof import("@/lib/ai/chat")>()),
  chat: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

type Person = Parameters<typeof actAs>[0];
type Seeded = {
  person: Person;
  accountId: string;
  statementId: string;
  categoryId: string;
};
const OPENING = 5_000_000;

async function seedPerson() {
  const id = randomUUID();
  const [person] = await db
    .insert(user)
    .values({ id, name: "Asha Sample", email: `${id}@example.com` })
    .returning();
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  return person as Person;
}

async function seedAccount(person: Person) {
  const id = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id,
    userId: person.id,
    type: "savings",
    name: "Sample savings",
    balance: OPENING,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  });
  return id;
}

async function seedStatement(person: Person, accountId: string) {
  const id = newFinanceStatementId();
  await db.insert(financeStatements).values({
    id,
    userId: person.id,
    gmailMessageId: id,
    partId: "1",
    fileName: "s.pdf",
    receivedAt: new Date("2026-12-01T00:00:00Z"),
    status: "checked",
    accountId,
    periodStart: "2026-11-01",
    periodEnd: "2026-11-30",
  });
  return id;
}

async function seed(): Promise<Seeded> {
  const person = await seedPerson();
  const accountId = await seedAccount(person);
  const categoryId = randomUUID();
  await db.insert(financeCategories).values({
    id: categoryId,
    userId: person.id,
    kind: "expense",
    name: "Festival",
  });
  return {
    person,
    accountId,
    categoryId,
    statementId: await seedStatement(person, accountId),
  };
}

/** A row, without posting it: balances start from `OPENING` either way. */
async function transaction(
  s: Seeded,
  amount: number,
  values: Partial<typeof financeTransactions.$inferInsert> = {},
) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: s.person.id,
    accountId: s.accountId,
    direction: "debit",
    amount,
    // 09:45 in India.
    occurredAt: new Date("2026-11-14T04:15:00Z"),
    description: "Sample entry",
    ...values,
  });
  return id;
}

/** A line, and unless told otherwise the waiting row it was added as. */
async function line(
  s: Seeded,
  amount: number,
  values: Partial<typeof financeStatementLines.$inferInsert> = {},
  row: Partial<typeof financeTransactions.$inferInsert> = {},
) {
  const transactionId =
    values.outcome && values.outcome !== "added"
      ? null
      : await transaction(s, amount, {
          status: "needs_review",
          source: "statement",
          direction: values.direction ?? "debit",
          description: "SAMPLE LINE",
          ...row,
        });
  const id = newFinanceStatementLineId();
  const [{ position } = { position: -1 }] = (
    await db
      .select({ position: financeStatementLines.position })
      .from(financeStatementLines)
      .where(eq(financeStatementLines.statementId, s.statementId))
      .orderBy(asc(financeStatementLines.position))
  ).slice(-1);
  await db.insert(financeStatementLines).values({
    id,
    statementId: s.statementId,
    userId: s.person.id,
    position: position + 1,
    day: "2026-11-14",
    description: "SAMPLE LINE",
    direction: "debit",
    amount,
    outcome: "added",
    transactionId,
    ...values,
  });
  return id;
}

const balance = async (id: string) =>
  (
    await db
      .select({ balance: financeAccounts.balance })
      .from(financeAccounts)
      .where(eq(financeAccounts.id, id))
  )[0].balance;
const rows = (s: Seeded) =>
  db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.userId, s.person.id))
    .orderBy(asc(financeTransactions.amount));
const lineRows = (s: Seeded) =>
  db
    .select()
    .from(financeStatementLines)
    .where(eq(financeStatementLines.statementId, s.statementId))
    .orderBy(asc(financeStatementLines.position));
const fix = (
  s: Seeded,
  transactionId: string,
  action: "link" | "split" | "correct",
  lineIds: string[],
) =>
  actAs(s.person, () =>
    fixStatementEntry({
      statementId: s.statementId,
      transactionId,
      action,
      lineIds,
    }),
  );
const error = (result: { ok: boolean }) =>
  (result as { error?: string }).error ?? "";

let s: Seeded;
beforeEach(async () => {
  s = await seed();
});

/** One entry of 16,000 the bank printed as three payments. */
async function festival() {
  const entry = await transaction(s, 1_600_000, {
    categoryId: s.categoryId,
    counterparty: "Florist",
    notes: "Cash and flowers",
  });
  const ids = [
    await line(s, 200_000),
    await line(s, 900_000),
    await line(s, 500_000),
  ];
  return { entry, ids };
}

describe("matching an entry to several lines", () => {
  it("ties them all, drops their waiting rows and moves no balance", async () => {
    const { entry, ids } = await festival();
    const waiting = (await lineRows(s))[0].transactionId as string;
    const file = randomUUID();
    await db.insert(financeAttachments).values({
      id: file,
      userId: s.person.id,
      transactionId: waiting,
      fileName: "bill.pdf",
      contentType: "application/pdf",
      sizeBytes: 1,
    });
    const before = await getStatement(s.person.id, s.statementId);
    expect(before?.booksOnly).toMatchObject([
      { id: entry, suggestion: { lineIds: ids, actions: ["link", "split"] } },
    ]);

    expect(await fix(s, entry, "link", ids)).toEqual({ ok: true });

    expect(await rows(s)).toMatchObject([
      { id: entry, amount: 1_600_000, status: "confirmed" },
    ]);
    for (const row of await lineRows(s)) {
      expect(row).toMatchObject({ outcome: "matched", transactionId: entry });
    }
    expect(await balance(s.accountId)).toBe(OPENING);
    const [kept] = await db
      .select()
      .from(financeAttachments)
      .where(eq(financeAttachments.id, file));
    expect(kept.transactionId).toBe(entry);

    // Comparing again finds nothing to add or ask.
    await recheckStatement(s.person.id, s.statementId);
    expect(await rows(s)).toHaveLength(1);
    expect((await getStatement(s.person.id, s.statementId))?.booksOnly).toEqual(
      [],
    );
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, s.person.id),
          eq(auditLogs.action, "finance.statement_entry.fixed"),
        ),
      );
    expect(log).toMatchObject({
      targetId: entry,
      metadata: { choice: "link", lineIds: ids },
    });
  });

  it("does it once when asked twice at the same moment", async () => {
    const { entry, ids } = await festival();
    const both = await Promise.all([
      fix(s, entry, "split", ids),
      fix(s, entry, "split", ids),
    ]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await rows(s)).toHaveLength(3);
    expect(await balance(s.accountId)).toBe(OPENING);
  });
});

describe("splitting an entry", () => {
  it("makes one confirmed entry per line, filed alike, balance the same", async () => {
    const { entry, ids } = await festival();
    // One line was never recorded.
    await db
      .delete(financeTransactions)
      .where(
        eq(
          financeTransactions.id,
          (await lineRows(s))[2].transactionId as string,
        ),
      );
    expect(await fix(s, entry, "split", ids)).toEqual({ ok: true });
    const parts = await rows(s);
    expect(parts.map((p) => p.amount)).toEqual([200_000, 500_000, 900_000]);
    for (const part of parts) {
      expect(part).toMatchObject({
        status: "confirmed",
        categoryId: s.categoryId,
        counterparty: "Florist",
        notes: "Cash and flowers",
        description: "Sample entry",
      });
    }
    expect(parts[0].id).toBe(entry);
    expect(await balance(s.accountId)).toBe(OPENING);
    const shown = await getStatement(s.person.id, s.statementId);
    expect(shown?.booksOnly).toEqual([]);
    expect(
      shown?.lines.every((l) => l.transaction?.status === "confirmed"),
    ).toBe(true);
  });
});

describe("correcting an entry", () => {
  it("takes the line's amount and day, keeps the time, moves the balance", async () => {
    const entry = await transaction(s, 259_200, {
      categoryId: s.categoryId,
      originalAmount: 1000,
      originalCurrency: "USD",
      exchangeRate: 259.2,
      exchangeRateDate: "2026-11-14",
    });
    const id = await line(s, 295_200, { day: "2026-11-20" });
    expect(await fix(s, entry, "correct", [id])).toEqual({ ok: true });
    const [row, ...others] = await rows(s);
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      id: entry,
      amount: 295_200,
      originalCurrency: null,
      categoryId: s.categoryId,
    });
    expect(toWallClock(row.occurredAt)).toBe("2026-11-20T09:45");
    expect(await balance(s.accountId)).toBe(OPENING - 36_000);
  });

  it("turns money out into money in, private and without its category", async () => {
    const entry = await transaction(s, 40_000, { categoryId: s.categoryId });
    const id = await line(s, 40_000, { direction: "credit" });
    expect(await fix(s, entry, "correct", [id])).toEqual({ ok: true });
    expect(await rows(s)).toMatchObject([
      { direction: "credit", categoryId: null, scope: "personal" },
    ]);
    expect(await balance(s.accountId)).toBe(OPENING + 80_000);
  });

  it("leaves a transfer the other account's statement agrees with", async () => {
    const other = await seedAccount(s.person);
    const entry = await transaction(s, 40_000, {
      type: "transfer",
      settledAccountId: other,
    });
    const theirs = {
      ...s,
      statementId: await seedStatement(s.person, other),
    };
    const held = await line(theirs, 40_000, {
      outcome: "matched",
      direction: "credit",
    });
    await db
      .update(financeStatementLines)
      .set({ transactionId: entry })
      .where(eq(financeStatementLines.id, held));
    const id = await line(s, 45_000);
    expect(error(await fix(s, entry, "correct", [id]))).toMatch(
      /Another statement already agrees/,
    );
    expect(await balance(s.accountId)).toBe(OPENING);
    expect(await balance(other)).toBe(OPENING);
  });
});

describe("what it refuses, changing nothing", () => {
  const unchanged = async (run: () => Promise<{ ok: boolean }>) => {
    const before = [await rows(s), await lineRows(s)];
    const result = await run();
    expect(result.ok).toBe(false);
    expect([await rows(s), await lineRows(s)]).toEqual(before);
    expect(await balance(s.accountId)).toBe(OPENING);
    return error(result);
  };

  it("lines that don't add up, or were confirmed", async () => {
    const { entry, ids } = await festival();
    expect(await unchanged(() => fix(s, entry, "link", ids.slice(1)))).toMatch(
      /add up/,
    );
    await db
      .update(financeTransactions)
      .set({ status: "confirmed" })
      .where(
        eq(
          financeTransactions.id,
          (await lineRows(s))[0].transactionId as string,
        ),
      );
    expect(await unchanged(() => fix(s, entry, "link", ids))).toMatch(
      /already in your books/,
    );
  });

  it("a line whose row a bank email is paired with", async () => {
    const { entry, ids } = await festival();
    const waiting = (await lineRows(s))[0].transactionId as string;
    await transaction(s, 200_000, {
      status: "ignored",
      source: "gmail",
      notes: pairedNote(waiting, "SAMPLE LINE"),
    });
    expect(await unchanged(() => fix(s, entry, "link", ids))).toMatch(
      /bank email/,
    );
  });

  it("an entry a line already has, another statement's line, another owner", async () => {
    const { entry, ids } = await festival();
    const lines = await lineRows(s);
    expect(
      await unchanged(() =>
        fix(s, lines[0].transactionId as string, "link", ids),
      ),
    ).toMatch(/isn't one this statement lacks/);
    expect(
      await unchanged(() => fix(s, entry, "link", [...ids, "fsl_other"])),
    ).toMatch(/gone/);
    const stranger = await seedPerson();
    expect(
      await unchanged(() =>
        actAs(stranger, () =>
          fixStatementEntry({
            statementId: s.statementId,
            transactionId: entry,
            action: "link",
            lineIds: ids,
          }),
        ),
      ),
    ).toMatch(/isn't one this statement lacks/);
    expect(
      await unchanged(() =>
        fix(s, entry, "link", "nope" as unknown as string[]),
      ),
    ).not.toBe("");
  });
});

describe("keeping an entry, and the tools", () => {
  it("stops asking about it, and can ask again", async () => {
    const entry = await transaction(s, 259_200);
    const tool = (name: string, input: Record<string, unknown>) =>
      actAs(s.person, () => runTool(name, input, { ownerId: s.person.id }));
    const target = { statementId: s.statementId, transactionId: entry };
    const booksOnly = async () =>
      (await listStatements(s.person.id, { limit: 10, offset: 0 }))
        .statements[0].booksOnly;
    expect(await booksOnly()).toBe(1);
    const kept = await tool("fix_statement_entry", {
      ...target,
      action: "keep",
    });
    expect(kept.error).toBeFalsy();
    expect(await booksOnly()).toBe(0);
    const read = JSON.parse(
      (await tool("get_statement", { id: s.statementId, outcome: "kept" }))
        .content,
    );
    expect(read).toMatchObject({
      counts: { booksOnly: 0, kept: 1 },
      booksOnly: [{ id: entry, amount: 2592 }],
    });
    await tool("fix_statement_entry", { ...target, action: "unkeep" });
    expect(await booksOnly()).toBe(1);
  });

  it("gives the tool a suggestion in rupees it can pass straight back", async () => {
    const entry = await transaction(s, 259_200);
    const id = await line(s, 295_200);
    const tool = (name: string, input: Record<string, unknown>) =>
      actAs(s.person, () => runTool(name, input, { ownerId: s.person.id }));
    const [row] = JSON.parse(
      (await tool("get_statement", { id: s.statementId })).content,
    ).booksOnly;
    expect(row.suggestion).toEqual({
      lineIds: [id],
      actions: ["correct"],
      change: { amount: 2952 },
    });
    const missing = await tool("fix_statement_entry", {
      statementId: s.statementId,
      transactionId: entry,
      action: "correct",
    });
    expect(missing.error).toBe(true);
    const done = await tool("fix_statement_entry", {
      statementId: s.statementId,
      transactionId: entry,
      action: row.suggestion.actions[0],
      lineIds: row.suggestion.lineIds,
    });
    expect(done.error).toBeFalsy();
    expect(await balance(s.accountId)).toBe(OPENING - 36_000);
  });
});

describe("asking the AI", () => {
  const ask = async () => {
    const { content, error: failed } = await actAs(s.person, () =>
      runTool(
        "suggest_statement_fixes",
        { statementId: s.statementId },
        { ownerId: s.person.id },
      ),
    );
    return failed ? { failed: content } : JSON.parse(content);
  };

  it("gives picks the tools can use, and changes nothing", async () => {
    const entry = await transaction(s, 50_000);
    const picked = await line(s, 52_500);
    await line(s, 40_000);
    const before = [await rows(s), await lineRows(s)];
    vi.mocked(chat).mockResolvedValue(
      JSON.stringify({
        answers: [{ question: "Q1", answer: "A", reason: "Same shop." }],
      }),
    );
    expect(await ask()).toEqual({
      asked: 1,
      entries: [
        {
          transactionId: entry,
          reason: "Same shop.",
          lineIds: [picked],
          actions: ["correct"],
        },
      ],
      lines: [],
    });
    expect([await rows(s), await lineRows(s)]).toEqual(before);
  });

  it("asks nothing when no line comes close", async () => {
    vi.mocked(chat).mockClear();
    await transaction(s, 259_200);
    await line(s, 200, { direction: "credit" });
    expect(await ask()).toEqual({ asked: 0, entries: [], lines: [] });
    expect(chat).not.toHaveBeenCalled();
  });
});

describe("fuel surcharge confirmation", () => {
  const tool = (name: string, input: Record<string, unknown>) =>
    actAs(s.person, () => runTool(name, input, { ownerId: s.person.id }));
  async function fuel(
    status: "confirmed" | "needs_review",
    amount = 273494,
    description = "EMI DHANALAKSHMI ENTERPRISECOIMBATORE",
  ) {
    await db
      .update(financeAccounts)
      .set({ type: "credit_card" })
      .where(eq(financeAccounts.id, s.accountId));
    await db
      .update(financeCategories)
      .set({ name: "Fuel" })
      .where(eq(financeCategories.id, s.categoryId));
    const transactionId = await transaction(s, 270304, {
      source: "gmail",
      categoryId: s.categoryId,
      description: "Card spent at DHANALAKSHMI ENTERPRISE",
      notes: "Original receipt",
    });
    const lineId = await line(
      s,
      amount,
      { description },
      { categoryId: s.categoryId, status },
    );
    return { statementId: s.statementId, transactionId, lineIds: [lineId] };
  }
  it.each(["confirmed", "needs_review"] as const)(
    "merges a %s statement row only after approval and preserves the credit",
    async (status) => {
      const target = await fuel(status);
      const waiver = await line(
        s,
        2708,
        { description: "PETRO SURCHARGE WAIVER", direction: "credit" },
        { status: "confirmed" },
      );
      const [book] = JSON.parse(
        (await tool("get_statement", { id: s.statementId })).content,
      ).booksOnly;
      expect(book.fuelPair).toMatchObject({
        lineId: target.lineIds[0],
        amount: 2734.94,
        difference: 31.9,
        posted: status === "confirmed",
        waiver: { lineId: waiver, amount: 27.08 },
      });
      expect(await rows(s)).toHaveLength(3);
      expect(await balance(s.accountId)).toBe(OPENING);
      const args = {
        ...target,
        action: "merge_fuel",
        version: book.fuelPair.version,
      };
      expect((await tool("fix_statement_entry", args)).error).toBeFalsy();
      expect((await tool("fix_statement_entry", args)).error).toBe(true);
      expect(await balance(s.accountId)).toBe(
        OPENING + (status === "confirmed" ? -270304 : 3190),
      );
      expect(await rows(s)).toMatchObject([
        { direction: "credit", amount: 2708, status: "confirmed" },
        {
          id: target.transactionId,
          amount: 273494,
          source: "gmail",
          notes: "Original receipt",
        },
      ]);
      expect(await lineRows(s)).toMatchObject([
        { outcome: "matched", transactionId: target.transactionId },
        { id: waiver, outcome: "added" },
      ]);
      await recheckStatement(s.person.id, s.statementId);
      expect(
        (await getStatement(s.person.id, s.statementId))?.booksOnly,
      ).toEqual([]);
      const [log] = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.userId, s.person.id),
            eq(auditLogs.action, "finance.statement_entry.fixed"),
          ),
        );
      expect(log).toMatchObject({
        actorId: s.person.id,
        targetId: target.transactionId,
        metadata: {
          choice: "merge_fuel",
          removed: [book.fuelPair.statementTransactionId],
        },
      });
    },
  );
  it("withholds ambiguous pairs at the same merchant", async () => {
    await fuel("confirmed");
    await transaction(s, 270305, {
      source: "gmail",
      categoryId: s.categoryId,
      description: "Card spent at DHANALAKSHMI ENTERPRISE",
    });
    const statement = await getStatement(s.person.id, s.statementId);
    expect(statement?.booksOnly).toHaveLength(2);
    expect(statement?.booksOnly.some((row) => row.fuelPair)).toBe(false);
  });
  it("rejects a stale confirmation and honors keep both without a waiver", async () => {
    const target = await fuel("needs_review");
    const pair = (await getStatement(s.person.id, s.statementId))?.booksOnly[0]
      .fuelPair;
    expect(pair?.waiver).toBeNull();
    await db
      .update(financeTransactions)
      .set({ amount: 270300 })
      .where(eq(financeTransactions.id, target.transactionId));
    expect(
      (
        await tool("fix_statement_entry", {
          ...target,
          action: "merge_fuel",
          version: pair?.version,
        })
      ).error,
    ).toBe(true);
    expect(
      (
        await tool("fix_statement_entry", {
          statementId: s.statementId,
          transactionId: target.transactionId,
          action: "keep",
        })
      ).error,
    ).toBeFalsy();
    expect((await getStatement(s.person.id, s.statementId))?.booksOnly).toEqual(
      [],
    );
    expect(await rows(s)).toHaveLength(2);
    expect(await balance(s.accountId)).toBe(OPENING);
  });
  it.each([
    [275711, "DHANALAKSHMI ENTERPRISE"],
    [273494, "DIFFERENT MERCHANT"],
  ] as const)("excludes mismatched charges %s %s", async (amount, name) => {
    await fuel("confirmed", amount, name);
    expect(
      (await getStatement(s.person.id, s.statementId))?.booksOnly[0].fuelPair,
    ).toBeUndefined();
  });
});
