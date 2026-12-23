import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { buildLineViews } from "@/app/app/finance/settlement/line-views";
import { actAs } from "@/lib/actions";
import { replaceUserApps } from "@/lib/app-access";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeCategories,
  financeRecurringBills,
  financeSettlementItems,
  financeSettlements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newFinanceAccountId,
  newFinanceCategoryId,
  newFinanceSettlementId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { loadCardDues } from "./analytics";
import { runTool } from "./assistant-tools";
import { loadFinance, loadSettlement } from "./queries";

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const TICKED = "2026-11-30T14:36";

async function seed() {
  const id = randomUUID();
  const [owner] = await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` })
    .returning();
  await replaceUserApps(id, ["finance"], id);
  const bank = newFinanceAccountId();
  const parking = newFinanceAccountId();
  const loan = newFinanceAccountId();
  const card = newFinanceAccountId();
  await db.insert(financeAccounts).values([
    { id: bank, userId: id, name: "Bank", type: "savings", balance: 10000000 },
    {
      id: parking,
      userId: id,
      name: "Household",
      type: "savings",
      balance: 100000,
    },
    { id: loan, userId: id, name: "Car loan", type: "loan", balance: 500000 },
    {
      id: card,
      userId: id,
      name: "Card",
      type: "credit_card",
      balance: 400000,
      dueDay: 8,
      statementDay: 20,
    },
  ]);
  const rent = newFinanceCategoryId();
  await db
    .insert(financeCategories)
    .values({ id: rent, userId: id, name: "Rent", kind: "expense" });
  const settlementId = newFinanceSettlementId();
  await db.insert(financeSettlements).values({
    id: settlementId,
    userId: id,
    month: "2026-11",
    periodStart: new Date("2026-10-30T03:30:00Z"),
  });
  return {
    owner,
    ownerId: id,
    settlementId,
    bank,
    parking,
    loan,
    card,
    rent,
  };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

async function call(s: Seeded, name: string, input: Record<string, unknown>) {
  return actAs(s.owner, () => runTool(name, input, { ownerId: s.ownerId }));
}
async function ok(s: Seeded, name: string, input: Record<string, unknown>) {
  const answer = await call(s, name, input);
  expect(answer.error, answer.content).toBe(false);
  return JSON.parse(answer.content);
}
const item = async (id: string) =>
  (
    await db
      .select()
      .from(financeSettlementItems)
      .where(eq(financeSettlementItems.id, id))
  )[0];

async function addLine(s: Seeded, input: Record<string, unknown>) {
  const added = await ok(s, "add_settlement_item", {
    settlementId: s.settlementId,
    section: "bills",
    ...input,
  });
  return added.data.id as string;
}

describe("a transfer can pay a loan", () => {
  it("accepts a loan as the destination and ticks it", async () => {
    const s = await seed();
    const id = await addLine(s, {
      name: "Car loan EMI",
      type: "transfer",
      accountId: s.bank,
      toAccountId: s.loan,
      amount: 26154,
    });
    await ok(s, "edit_settlement_item", { id, paidAt: TICKED });
    const paid = await ok(s, "pay_settlement_item", { id });
    expect(paid.data.outcome).toBe("recorded");
    const [loan] = await db
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.id, s.loan));
    expect(loan.balance).toBe(500000 - 2615400);
  });
});

describe("editing keeps the pay date", () => {
  it("a form that omits the date leaves it, and one that sends it moves it", async () => {
    const s = await seed();
    const id = await addLine(s, {
      name: "Rent",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      amount: 100,
    });
    await ok(s, "edit_settlement_item", { id, paidAt: TICKED });
    const before = (await item(id)).payAt;
    expect(before).not.toBeNull();

    const { saveSettlementItem } = await import(
      "@/app/app/finance/settlement-actions"
    );
    const data = new FormData();
    for (const [k, v] of Object.entries({
      id,
      section: "bills",
      name: "Rent",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      amount: "100",
      currency: "INR",
    })) {
      data.set(k, v);
    }
    const saved = await actAs(s.owner, () => saveSettlementItem(data));
    expect(saved.ok).toBe(true);
    expect((await item(id)).payAt).toEqual(before);

    data.set("paidAt", "2026-11-28T10:00");
    await actAs(s.owner, () => saveSettlementItem(data));
    expect((await item(id)).payAt?.toISOString()).toBe(
      "2026-11-28T04:30:00.000Z",
    );
  });
});

describe("a card with nothing owed stays out of Pay remaining", () => {
  it("skips it and still pays the rest", async () => {
    const s = await seed();
    const empty = await addLine(s, {
      name: "Empty card",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.card,
    });
    const rent = await addLine(s, {
      name: "Rent",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      amount: 500,
    });
    // Nothing owed: a blank amount that starts at nothing.
    await db
      .update(financeSettlementItems)
      .set({ amount: null })
      .where(eq(financeSettlementItems.id, empty));

    const answer = await ok(s, "pay_settlement_items", { ids: [empty, rent] });

    expect(answer.data.skipped).toBe(1);
    expect(answer.data.paid).toBe(1);
    expect((await item(empty)).transactionId).toBeNull();
    expect((await item(rent)).transactionId).not.toBeNull();
  });
});

describe("family money in a recurring bill", () => {
  it("is kept by the recurring bill and starts as family money", async () => {
    const s = await seed();
    await ok(s, "save_recurring_bill", {
      name: "Family support",
      type: "transfer",
      accountId: s.bank,
      toAccountId: s.parking,
      amount: 42000,
      sendLater: true,
    });
    const listed = await ok(s, "list_recurring_bills", {});
    expect(listed[0].sendLater).toBe(true);
    // Only a transfer can be family money.
    const refused = await call(s, "save_recurring_bill", {
      name: "Rent",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      sendLater: true,
    });
    expect(refused.error).toBe(true);

    await ok(s, "start_settlement", {
      month: "2026-12",
      periodStart: "2026-12-01T09:00",
    });
    const started = await ok(s, "get_settlement", { month: "2026-12" });
    const line = started.items.find(
      (i: { name: string }) => i.name === "Family support",
    );
    expect(line.sendLater).toBe(true);
    const [bill] = await db
      .select()
      .from(financeRecurringBills)
      .where(eq(financeRecurringBills.userId, s.ownerId));
    expect(bill.sendLater).toBe(true);
  });
});

describe("a budget line can be removed", () => {
  it("deletes it from the cycle", async () => {
    const s = await seed();
    const id = await addLine(s, {
      section: "budget",
      name: "Rent",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      amount: 1000,
    });
    await ok(s, "delete_settlement_item", { id });
    expect(await item(id)).toBeUndefined();
  });
});

describe("a paid card line keeps its own statement", () => {
  it("reads the bill month of the statement the payment was made against", async () => {
    // The card's current statement depends on today: pin it to late November.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T06:30:00Z"));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const s = await seed();
    // Paid on 5 Oct, two statements before today's: the 20 Sep statement.
    const october = newFinanceSettlementId();
    await db.insert(financeSettlements).values({
      id: october,
      userId: s.ownerId,
      month: "2026-10",
      periodStart: new Date("2026-09-30T03:30:00Z"),
    });
    const added = await ok(s, "add_settlement_item", {
      settlementId: october,
      section: "bills",
      name: "Card",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.card,
      amount: 4000,
    });
    const id = added.data.id as string;
    await ok(s, "edit_settlement_item", { id, paidAt: "2026-10-05T10:00" });
    await ok(s, "pay_settlement_item", { id });

    const data = await loadSettlement(s.ownerId, "2026-10");
    if (!data) throw new Error("no settlement");
    const { accounts } = await loadFinance(s.ownerId);
    const dues = await loadCardDues(s.ownerId, accounts);
    const lines = await buildLineViews({
      ownerId: s.ownerId,
      items: data.items,
      accounts,
      categoryNames: new Map(),
      dues,
      opens: "2026-10",
    });
    const card = lines.find((l) => l.id === id)?.card;
    // Today's statement (20 Nov) would say Nov.
    expect(card?.settlesLabel).toBe("Sept bill · Paid Oct");
    expect(dues.get(s.card)?.statementDay.slice(0, 7)).toBe("2026-11");
  });
});

describe("marking family money sent checks the links on the server", () => {
  async function sendLine(s: Seeded) {
    const id = await addLine(s, {
      name: "Family support",
      type: "transfer",
      accountId: s.bank,
      toAccountId: s.parking,
      amount: 1000,
      sendLater: true,
    });
    await ok(s, "edit_settlement_item", { id, paidAt: TICKED });
    await ok(s, "pay_settlement_item", { id });
    return id;
  }
  const debit = async (
    s: Seeded,
    extra: Partial<typeof financeTransactions.$inferInsert> = {},
  ) => {
    const id = newFinanceTransactionId();
    await db.insert(financeTransactions).values({
      id,
      userId: s.ownerId,
      accountId: s.parking,
      type: "transaction",
      direction: "debit",
      amount: 50000,
      occurredAt: new Date("2026-12-02T05:00:00Z"),
      description: "UPI to family",
      status: "confirmed",
      source: "manual",
      ...extra,
    });
    return id;
  };

  it("links a real later debit and refuses everything the picker hides", async () => {
    const s = await seed();
    const lineId = await sendLine(s);
    const good = await debit(s);
    const ignored = await debit(s, { status: "ignored" });
    const adjustment = await debit(s, { balanceCheck: true });
    const before = await debit(s, {
      occurredAt: new Date("2026-11-20T05:00:00Z"),
    });
    const other = await debit(s, { accountId: s.bank });
    for (const bad of [ignored, adjustment, before, other]) {
      const refused = await call(s, "mark_settlement_item_sent", {
        id: lineId,
        transactionIds: [bad],
      });
      expect(refused.error, bad).toBe(true);
      expect((await item(lineId)).sentAt).toBeNull();
    }
    // Already some line's own payment.
    const linked = await debit(s);
    const rentLine = await addLine(s, {
      name: "Other",
      type: "transaction",
      accountId: s.parking,
      categoryId: s.rent,
      amount: 500,
    });
    await db
      .update(financeSettlementItems)
      .set({ transactionId: linked })
      .where(eq(financeSettlementItems.id, rentLine));
    const refused = await call(s, "mark_settlement_item_sent", {
      id: lineId,
      transactionIds: [linked],
    });
    expect(refused.error).toBe(true);

    await ok(s, "mark_settlement_item_sent", {
      id: lineId,
      transactionIds: [good],
    });
    expect((await item(lineId)).sentAt).not.toBeNull();
  });
});
