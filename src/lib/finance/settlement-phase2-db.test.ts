import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { replaceUserApps } from "@/lib/app-access";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeCreditLimitGroups,
  financeEmailImports,
  financeInstitutions,
  financeSettlementItems,
  financeSettlements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newFinanceAccountId,
  newFinanceInstitutionId,
  newFinanceLimitGroupId,
  newFinanceSettlementId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { runTool } from "./assistant-tools";

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const TICKED = "2026-11-30T14:36";
const TICKED_AT = new Date("2026-11-30T09:06:00Z");
const DAY = 86_400_000;

/**
 * A bank, a savings account family money waits in, and ICICI's two cards on
 * one limit and one statement: the Mastercard carries the due day, the RuPay
 * card does not. The pool owes ₹4,000 (₹3,000 and ₹1,000).
 */
async function seed() {
  const id = randomUUID();
  const [owner] = await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` })
    .returning();
  await replaceUserApps(id, ["finance"], id);
  const bank = newFinanceAccountId();
  const savings = newFinanceAccountId();
  const mastercard = newFinanceAccountId();
  const rupay = newFinanceAccountId();
  const institution = newFinanceInstitutionId();
  const group = newFinanceLimitGroupId();
  await db
    .insert(financeInstitutions)
    .values({ id: institution, userId: id, name: "ICICI" });
  await db.insert(financeCreditLimitGroups).values({
    id: group,
    userId: id,
    institutionId: institution,
    name: "MakeMyTrip",
    creditLimit: 100000000,
  });
  await db.insert(financeAccounts).values([
    { id: bank, userId: id, name: "Bank", type: "savings", balance: 10000000 },
    {
      id: savings,
      userId: id,
      name: "Savings",
      type: "savings",
      balance: 5000000,
    },
    {
      id: mastercard,
      userId: id,
      name: "MakeMyTrip Mastercard",
      type: "credit_card",
      balance: 300000,
      dueDay: 4,
      statementDay: 20,
      limitGroupId: group,
    },
    {
      id: rupay,
      userId: id,
      name: "MakeMyTrip RuPay",
      type: "credit_card",
      balance: 100000,
      limitGroupId: group,
    },
  ]);
  const settlementId = newFinanceSettlementId();
  await db.insert(financeSettlements).values({
    id: settlementId,
    userId: id,
    month: "2026-11",
    periodStart: new Date("2026-10-30T03:30:00Z"),
  });
  return { owner, ownerId: id, settlementId, bank, savings, mastercard, rupay };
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

const rows = (s: Seeded) =>
  db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.userId, s.ownerId));

async function balance(id: string) {
  const [row] = await db
    .select({ balance: financeAccounts.balance })
    .from(financeAccounts)
    .where(eq(financeAccounts.id, id));
  return row.balance;
}

async function line(s: Seeded, input: Record<string, unknown>) {
  const added = await ok(s, "add_settlement_item", {
    settlementId: s.settlementId,
    section: "bills",
    ...input,
  });
  const id = added.data.id as string;
  await ok(s, "edit_settlement_item", { id, paidAt: TICKED });
  return id;
}

/** A bank alert already imported and waiting for review. */
async function alert(
  s: Seeded,
  extra: Partial<typeof financeTransactions.$inferInsert> & {
    accountId: string;
  },
) {
  const importId = randomUUID();
  await db.insert(financeEmailImports).values({
    id: importId,
    userId: s.ownerId,
    gmailMessageId: randomUUID(),
    receivedAt: TICKED_AT,
    status: "imported",
  });
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: s.ownerId,
    type: "transaction",
    direction: "debit",
    amount: 400000,
    occurredAt: new Date(TICKED_AT.getTime() - 3 * 60_000),
    description: "UPI to CRED Club",
    status: "needs_review",
    source: "gmail",
    emailImportId: importId,
    ...extra,
  });
  return id;
}

async function item(id: string) {
  const [row] = await db
    .select()
    .from(financeSettlementItems)
    .where(eq(financeSettlementItems.id, id));
  return row;
}

describe("suggested matches", () => {
  it("offers a near alert, links it on Confirm and takes the bank's figure", async () => {
    const s = await seed();
    const id = await line(s, {
      name: "MakeMyTrip Mastercard",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.mastercard,
      amount: 40561.46,
    });
    const near = await alert(s, { accountId: s.bank, amount: 4073379 });

    const sheet = await ok(s, "get_settlement", { month: "2026-11" });
    expect(sheet.items[0].suggestion).toMatchObject({
      transactionId: near,
      kind: "near",
      differenceRupees: 172.33,
    });

    // A plain tick does not link a near payment.
    const paid = await ok(s, "pay_settlement_item", {
      id,
      transactionId: near,
    });
    expect(paid.data.outcome).toBe("matched");
    const line1 = await item(id);
    expect(line1.amount).toBe(4073379);
    expect(line1.transactionId).toBe(near);
    // ₹40,733.79 off the bank and off the pool's bill.
    expect(await balance(s.bank)).toBe(10000000 - 4073379);
  });

  it("does not link a near alert on a plain tick, and 'Not this' hides it", async () => {
    const s = await seed();
    const id = await line(s, {
      name: "Card",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.mastercard,
      amount: 4000,
    });
    const near = await alert(s, { accountId: s.bank, amount: 405000 });
    await ok(s, "dismiss_settlement_match", { id, transactionId: near });
    const sheet = await ok(s, "get_settlement", { month: "2026-11" });
    expect(sheet.items[0].suggestion).toBeNull();
    const paid = await ok(s, "pay_settlement_item", { id });
    expect(paid.data.outcome).toBe("recorded");
    expect((await rows(s)).find((r) => r.id === near)?.status).toBe(
      "needs_review",
    );
  });

  it("Pay remaining confirms a single suggestion, records the rest and marks nothing sent", async () => {
    const s = await seed();
    const card = await line(s, {
      name: "Card",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.mastercard,
      amount: 4000,
    });
    const near = await alert(s, { accountId: s.bank, amount: 405000 });
    const rent = await line(s, {
      name: "Rent",
      type: "transfer",
      accountId: s.bank,
      toAccountId: s.savings,
      amount: 1000,
      sendLater: true,
    });
    const paid = await ok(s, "pay_settlement_items", { ids: [card, rent] });
    expect(paid.data).toMatchObject({ paid: 2, matched: 1, waiting: 1 });
    expect((await item(card)).transactionId).toBe(near);
    const family = await item(rent);
    expect(family.transactionId).not.toBeNull();
    expect(family.sentAt).toBeNull();
  });
});

describe("a card pool", () => {
  it("matches a bill payment imported to the partner card", async () => {
    const s = await seed();
    const id = await line(s, {
      name: "MakeMyTrip Mastercard",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.mastercard,
      amount: 4000,
    });
    // CRED's debit was recognised as a payment to the RuPay card.
    const debit = await alert(s, {
      accountId: s.bank,
      type: "bill_settlement",
      settledAccountId: s.rupay,
    });
    const paid = await ok(s, "pay_settlement_item", { id });
    expect(paid.data).toMatchObject({
      outcome: "matched",
      transactionId: debit,
    });
  });

  it("pairs a credit on either card with the payment", async () => {
    const s = await seed();
    const id = await line(s, {
      name: "MakeMyTrip Mastercard",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.mastercard,
      amount: 4000,
    });
    const credit = await alert(s, {
      accountId: s.rupay,
      direction: "credit",
      description: "CRED bill payment to ICICI card",
    });
    await ok(s, "pay_settlement_item", { id });
    expect((await rows(s)).find((r) => r.id === credit)?.status).toBe(
      "ignored",
    );
  });

  it("carries a pool's card bill once, at the pool's whole due", async () => {
    const s = await seed();
    await line(s, {
      name: "MakeMyTrip Mastercard",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.mastercard,
      amount: 3000,
    });
    // A second line, to the partner card, for the same statement.
    await line(s, {
      name: "MakeMyTrip RuPay",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.rupay,
      amount: 1000,
    });
    await ok(s, "start_settlement", {
      month: "2026-12",
      periodStart: "2026-12-31T12:00",
    });
    const sheet = await ok(s, "get_settlement", { month: "2026-12" });
    const bills = sheet.items.filter(
      (i: { type: string }) => i.type === "bill_settlement",
    );
    expect(bills).toHaveLength(1);
    expect(bills[0].amount).toBe(4000);
    expect(bills[0].coversAccounts).toHaveLength(2);
  });
});

describe("send later", () => {
  async function familyLine(s: Seeded) {
    return line(s, {
      name: "Family support",
      type: "transfer",
      accountId: s.bank,
      toAccountId: s.savings,
      amount: 42000,
      sendLater: true,
    });
  }

  it("sets aside with the transfer, then marks sent with the later debits linked", async () => {
    const s = await seed();
    const id = await familyLine(s);
    await ok(s, "pay_settlement_item", { id });
    expect(await balance(s.bank)).toBe(10000000 - 4200000);
    expect(await balance(s.savings)).toBe(5000000 + 4200000);

    const atm = await alert(s, {
      accountId: s.savings,
      amount: 1500000,
      description: "ATM cash",
      occurredAt: new Date(TICKED_AT.getTime() + DAY),
    });
    const upi = await alert(s, {
      accountId: s.savings,
      amount: 2700000,
      description: "UPI to family",
      occurredAt: new Date(TICKED_AT.getTime() + 2 * DAY),
    });
    const late = await alert(s, {
      accountId: s.savings,
      amount: 100,
      occurredAt: new Date(TICKED_AT.getTime() + 9 * DAY),
    });

    const sheet = await ok(s, "get_settlement", { month: "2026-11" });
    const candidates = sheet.items[0].sendCandidates.map(
      (c: { transactionId: string }) => c.transactionId,
    );
    expect(candidates.sort()).toEqual([atm, upi].sort());
    expect(candidates).not.toContain(late);

    await ok(s, "mark_settlement_item_sent", {
      id,
      transactionIds: [atm, upi],
    });
    const sent = await ok(s, "get_settlement", { month: "2026-11" });
    expect(sent.items[0].sentAt).not.toBeNull();
    expect(sent.items[0].sentTransactionIds.sort()).toEqual([atm, upi].sort());
    // The debits keep their own status; marking sent moves no balance.
    expect(await balance(s.savings)).toBe(5000000 + 4200000);

    const refused = await call(s, "undo_settlement_item", { id });
    expect(refused.error).toBe(true);
    await ok(s, "unmark_settlement_item_sent", { id });
    expect((await item(id)).sentAt).toBeNull();
    await ok(s, "undo_settlement_item", { id });
    expect(await balance(s.bank)).toBe(10000000);
  });

  it("may be marked sent with nothing linked, and not before it is set aside", async () => {
    const s = await seed();
    const id = await familyLine(s);
    const early = await call(s, "mark_settlement_item_sent", { id });
    expect(early.error).toBe(true);
    await ok(s, "pay_settlement_item", { id });
    await ok(s, "mark_settlement_item_sent", { id });
    expect((await item(id)).sentAt).not.toBeNull();
  });

  it("refuses debits from another account, and a debit already used", async () => {
    const s = await seed();
    const id = await familyLine(s);
    await ok(s, "pay_settlement_item", { id });
    const wrong = await alert(s, { accountId: s.bank, amount: 500 });
    expect(
      (
        await call(s, "mark_settlement_item_sent", {
          id,
          transactionIds: [wrong],
        })
      ).error,
    ).toBe(true);
    const other = await familyLine(s);
    await ok(s, "pay_settlement_item", { id: other });
    const used = await alert(s, { accountId: s.savings, amount: 500 });
    await ok(s, "mark_settlement_item_sent", { id, transactionIds: [used] });
    expect(
      (
        await call(s, "mark_settlement_item_sent", {
          id: other,
          transactionIds: [used],
        })
      ).error,
    ).toBe(true);
  });

  it("must be a transfer, and carries to the next cycle still family money", async () => {
    const s = await seed();
    const refused = await call(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Family",
      type: "transaction",
      accountId: s.bank,
      amount: 100,
      sendLater: true,
    });
    expect(refused.error).toBe(true);
    await familyLine(s);
    await ok(s, "start_settlement", {
      month: "2026-12",
      periodStart: "2026-12-31T12:00",
    });
    const sheet = await ok(s, "get_settlement", { month: "2026-12" });
    expect(sheet.items[0]).toMatchObject({
      name: "Family support",
      sendLater: true,
      sentAt: null,
      link: "pending",
    });
  });
});

describe("an alert for a ticked line", () => {
  it("merges an exact amount, and leaves one a paisa off alone", async () => {
    const s = await seed();
    const id = await line(s, {
      name: "Rent",
      type: "transfer",
      accountId: s.bank,
      toAccountId: s.savings,
      amount: 1000,
    });
    await ok(s, "pay_settlement_item", { id });
    expect(await balance(s.bank)).toBe(10000000 - 100000);
    const { record } = await import("./mail-importer");
    const result = await record(
      s.ownerId,
      null as unknown as string,
      {
        id: randomUUID(),
        threadId: "t",
        from: "a@b",
        to: "",
        subject: "x",
        date: TICKED_AT.toISOString(),
        snippet: "",
        unread: false,
        hasAttachment: false,
        labelIds: [],
        messageIdHeader: `<${randomUUID()}@x>`,
        cc: "",
        text: null,
        html: null,
        attachments: [],
        verifiedFrom: null,
      },
      {
        status: "imported",
        parser: "ai",
        card: { kind: "ordinary" },
        row: {
          id: newFinanceTransactionId(),
          userId: s.ownerId,
          accountId: s.bank,
          type: "transaction",
          direction: "debit",
          amount: 100001,
          occurredAt: TICKED_AT,
          description: "NEFT",
          status: "needs_review",
          source: "gmail",
          currency: "INR",
        },
      },
      "new",
    );
    // A paisa off is another payment until the owner says otherwise.
    expect(result).toEqual({ status: "imported" });
    expect((await rows(s)).length).toBe(2);
    expect((await item(id)).amount).toBe(100000);
    expect((await item(id)).matchedAt).toBeNull();
  });
});
