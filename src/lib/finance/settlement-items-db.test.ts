import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { saveSettlementItem } from "@/app/app/finance/settlement-actions";
import { actAs } from "@/lib/actions";
import { replaceUserApps } from "@/lib/app-access";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeCategories,
  financeSettlementItems,
  financeSettlements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newFinanceAccountId,
  newFinanceCategoryId,
  newFinanceSettlementId,
} from "@/lib/ids";
import { form, runTool } from "./assistant-tools";

// The tools import the server actions, which import the auth server; none
// of these tests reaches a session.
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

async function seed() {
  const id = randomUUID();
  const [owner] = await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` })
    .returning();
  await replaceUserApps(id, ["finance"], id);
  const bank = newFinanceAccountId();
  const card = newFinanceAccountId();
  const otherCard = newFinanceAccountId();
  await db.insert(financeAccounts).values([
    { id: bank, userId: id, name: "Bank", type: "savings", balance: 10000000 },
    // What each card owes, in paise.
    {
      id: card,
      userId: id,
      name: "Card",
      type: "credit_card",
      balance: 400000,
    },
    {
      id: otherCard,
      userId: id,
      name: "Other card",
      type: "credit_card",
      balance: 0,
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
  return { owner, ownerId: id, settlementId, bank, card, otherCard, rent };
}

type Seeded = Awaited<ReturnType<typeof seed>>;

async function call(
  { owner, ownerId }: Seeded,
  name: string,
  input: Record<string, unknown>,
) {
  return actAs(owner, () => runTool(name, input, { ownerId }));
}

async function ok(
  seeded: Seeded,
  name: string,
  input: Record<string, unknown>,
) {
  const answer = await call(seeded, name, input);
  expect(answer.error, answer.content).toBe(false);
  return JSON.parse(answer.content);
}

async function balances(seeded: Seeded) {
  const rows = await db
    .select({ id: financeAccounts.id, balance: financeAccounts.balance })
    .from(financeAccounts)
    .where(eq(financeAccounts.userId, seeded.ownerId));
  return Object.fromEntries(rows.map((r) => [r.id, r.balance]));
}

describe("settlement card bill lines", () => {
  it("refuses a payment line with no category, the shape a card bill took by mistake", async () => {
    const s = await seed();
    const answer = await call(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Card",
      type: "transaction",
      accountId: s.bank,
      amount: 4000,
    });
    expect(answer.error).toBe(true);
    expect(answer.content).toMatch(/Card bill/);
  });

  it("pays a card bill line down on the card, not as spending", async () => {
    const s = await seed();
    const added = await ok(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Card",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.card,
      amount: 4000,
    });
    await ok(s, "pay_settlement_item", { id: added.data.id });
    const after = await balances(s);
    expect(after[s.bank]).toBe(10000000 - 400000);
    expect(after[s.card]).toBe(0);
  });

  it("turns a paid payment line into a card bill, moving the balances to match", async () => {
    const s = await seed();
    // A line entered as a "Payment" from the other card and paid.
    const added = await ok(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Card",
      type: "transaction",
      accountId: s.otherCard,
      categoryId: s.rent,
      amount: 4000,
    });
    const id = added.data.id;
    await ok(s, "pay_settlement_item", { id });
    expect((await balances(s))[s.otherCard]).toBe(400000);

    await ok(s, "edit_settlement_item", {
      id,
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.card,
      paidAt: "2026-11-30T14:36",
    });

    const after = await balances(s);
    expect(after[s.otherCard]).toBe(0);
    expect(after[s.bank]).toBe(10000000 - 400000);
    expect(after[s.card]).toBe(0);
    const [line] = await db
      .select()
      .from(financeSettlementItems)
      .where(eq(financeSettlementItems.id, id));
    expect(line.type).toBe("bill_settlement");
    expect(line.amount).toBe(400000);
    const [paid] = await db
      .select()
      .from(financeTransactions)
      .where(eq(financeTransactions.id, line.transactionId as string));
    expect(paid.type).toBe("bill_settlement");
    expect(paid.settledAccountId).toBe(s.card);
    expect(paid.categoryId).toBeNull();
    expect(paid.occurredAt.toISOString()).toBe("2026-11-30T09:06:00.000Z");
  });

  it("keeps fields the edit leaves out", async () => {
    const s = await seed();
    const added = await ok(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "House rent",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      amount: 23600,
      notes: "Flat 4B",
    });
    await ok(s, "edit_settlement_item", { id: added.data.id, amount: 24000 });
    const [line] = await db
      .select()
      .from(financeSettlementItems)
      .where(eq(financeSettlementItems.id, added.data.id));
    expect(line).toMatchObject({
      name: "House rent",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      amount: 2400000,
      notes: "Flat 4B",
      recordTransaction: true,
    });
  });
});

describe("editing a paid line", () => {
  /** A card bill line, scheduled for `payAt` when given, then paid. */
  async function paidLine(s: Seeded, payAt?: string) {
    const added = await ok(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Card",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.card,
      amount: 4000,
    });
    const id = added.data.id as string;
    if (payAt) await ok(s, "edit_settlement_item", { id, paidAt: payAt });
    await ok(s, "pay_settlement_item", { id });
    const [line] = await db
      .select()
      .from(financeSettlementItems)
      .where(eq(financeSettlementItems.id, id));
    return { id, transactionId: line.transactionId as string };
  }

  async function occurredAt(transactionId: string) {
    const [row] = await db
      .select({ at: financeTransactions.occurredAt })
      .from(financeTransactions)
      .where(eq(financeTransactions.id, transactionId));
    return row.at.toISOString();
  }

  it("keeps a re-dated payment's date when an edit sends none", async () => {
    const s = await seed();
    const { id, transactionId } = await paidLine(s, "2026-11-30T14:36");
    await ok(s, "edit_settlement_item", { id, paidAt: "2026-12-01T10:00" });
    await ok(s, "edit_settlement_item", { id, notes: "Paid on CRED" });
    expect(await occurredAt(transactionId)).toBe("2026-12-01T04:30:00.000Z");
  });

  it("keeps the exact moment when the same minute is sent back", async () => {
    const s = await seed();
    const { id, transactionId } = await paidLine(s);
    // Paid at 14:36:27, which the sheet shows as 14:36.
    await db
      .update(financeTransactions)
      .set({ occurredAt: new Date("2026-11-30T09:06:27Z") })
      .where(eq(financeTransactions.id, transactionId));
    await ok(s, "edit_settlement_item", { id, paidAt: "2026-11-30T14:36" });
    expect(await occurredAt(transactionId)).toBe("2026-11-30T09:06:27.000Z");
  });
});

describe("a line ticked off without a transaction", () => {
  it("saves as a payment with no category", async () => {
    const s = await seed();
    const saved = await actAs(s.owner, () =>
      saveSettlementItem(
        form({
          settlementId: s.settlementId,
          section: "bills",
          name: "Maid",
          type: "transaction",
          accountId: s.bank,
          amount: "3000",
          recordTransaction: "off",
        }),
      ),
    );
    expect(saved.ok).toBe(true);
  });
});

describe("starting a cycle", () => {
  it("won't start before the time the previous cycle's lines were paid", async () => {
    const s = await seed();
    const added = await ok(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Card",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.card,
      amount: 4000,
    });
    await ok(s, "pay_settlement_item", { id: added.data.id });
    await ok(s, "edit_settlement_item", {
      id: added.data.id,
      paidAt: "2026-11-30T14:36",
    });

    const early = await call(s, "start_settlement", {
      month: "2026-12",
      periodStart: "2026-11-30T13:30",
    });
    expect(early.error).toBe(true);
    expect(early.content).toMatch(/Card on November 2026's sheet was paid/);

    await ok(s, "start_settlement", {
      month: "2026-12",
      periodStart: "2026-11-30T14:45",
    });
  });
});
