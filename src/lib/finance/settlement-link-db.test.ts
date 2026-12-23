import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { replaceUserApps } from "@/lib/app-access";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeCategories,
  financeEmailImports,
  financeMailboxes,
  financeSettlementItems,
  financeSettlements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newFinanceAccountId,
  newFinanceCategoryId,
  newFinanceMailboxId,
  newFinanceSettlementId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { runTool } from "./assistant-tools";
import { type Outcome, record } from "./mail-importer";

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// 30 Nov 2026 14:36 IST.
const TICKED = "2026-11-30T14:36";
const TICKED_AT = new Date("2026-11-30T09:06:00Z");

async function seed() {
  const id = randomUUID();
  const [owner] = await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` })
    .returning();
  await replaceUserApps(id, ["finance"], id);
  const bank = newFinanceAccountId();
  const card = newFinanceAccountId();
  await db.insert(financeAccounts).values([
    { id: bank, userId: id, name: "Bank", type: "savings", balance: 10000000 },
    {
      id: card,
      userId: id,
      name: "Card",
      type: "credit_card",
      balance: 400000,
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
  const mailboxId = newFinanceMailboxId();
  await db.insert(financeMailboxes).values({
    id: mailboxId,
    userId: id,
    email: `${id}@gmail.example`,
    refreshTokenEncrypted: "x",
    scope: "x",
  });
  return { owner, ownerId: id, settlementId, bank, card, rent, mailboxId };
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

async function balances(s: Seeded) {
  const rows = await db
    .select({ id: financeAccounts.id, balance: financeAccounts.balance })
    .from(financeAccounts)
    .where(eq(financeAccounts.userId, s.ownerId));
  return Object.fromEntries(rows.map((r) => [r.id, r.balance]));
}

const transactions = (s: Seeded) =>
  db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.userId, s.ownerId));

async function item(id: string) {
  const [row] = await db
    .select()
    .from(financeSettlementItems)
    .where(eq(financeSettlementItems.id, id));
  return row;
}

/** A rent line (₹23,600 from the bank) dated for the tick. */
async function rentLine(s: Seeded) {
  const added = await ok(s, "add_settlement_item", {
    settlementId: s.settlementId,
    section: "bills",
    name: "House rent",
    type: "transaction",
    accountId: s.bank,
    categoryId: s.rent,
    amount: 23600,
  });
  const id = added.data.id as string;
  await ok(s, "edit_settlement_item", { id, paidAt: TICKED });
  return id;
}

/** A card bill line of ₹4,000 to the card, dated for the tick. */
async function cardLine(s: Seeded) {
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
  await ok(s, "edit_settlement_item", { id, paidAt: TICKED });
  return id;
}

/** An imported bank alert waiting for review, as the importer files it. */
async function alertRow(
  s: Seeded,
  extra: Partial<typeof financeTransactions.$inferInsert> = {},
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
    accountId: s.bank,
    type: "transaction",
    direction: "debit",
    amount: 2360000,
    occurredAt: new Date(TICKED_AT.getTime() - 3 * 60_000),
    description: "UPI to DINESH BABU",
    counterparty: "DINESH BABU",
    reference: "133546283091",
    status: "needs_review",
    source: "gmail",
    emailImportId: importId,
    ...extra,
  });
  return id;
}

/** Records an email through the importer, as a sync would. */
async function importAlert(
  s: Seeded,
  row: Partial<Extract<Outcome, { status: "imported" }>["row"]> = {},
) {
  const outcome: Outcome = {
    status: "imported",
    parser: "ai",
    card: { kind: "ordinary" },
    row: {
      id: newFinanceTransactionId(),
      userId: s.ownerId,
      accountId: s.bank,
      type: "transaction",
      direction: "debit",
      amount: 2360000,
      occurredAt: new Date(TICKED_AT.getTime() - 3 * 60_000),
      description: "UPI to DINESH BABU",
      counterparty: "DINESH BABU",
      reference: "133546283091",
      status: "needs_review",
      source: "gmail",
      currency: "INR",
      ...row,
    },
  };
  return record(
    s.ownerId,
    s.mailboxId,
    {
      id: randomUUID(),
      threadId: "t",
      from: "alerts@bank.example",
      to: "",
      subject: "Alert",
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
    outcome,
    "new",
  );
}

describe("ticking a line when the alert is already imported", () => {
  it("links the imported payment instead of recording a second one", async () => {
    const s = await seed();
    const alertId = await alertRow(s);
    const id = await rentLine(s);

    const paid = await ok(s, "pay_settlement_item", { id });
    expect(paid.data).toMatchObject({
      outcome: "matched",
      transactionId: alertId,
    });

    const rows = await transactions(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: alertId,
      status: "confirmed",
      type: "transaction",
      categoryId: s.rent,
      reference: "133546283091",
      source: "gmail",
      description: "UPI to DINESH BABU",
    });
    expect((await balances(s))[s.bank]).toBe(10000000 - 2360000);
    const line = await item(id);
    expect(line.transactionId).toBe(alertId);
    expect(line.matchedAt).not.toBeNull();
  });

  it("turns a card bill alert into a bill payment and pairs the card's own credit", async () => {
    const s = await seed();
    const debit = await alertRow(s, {
      amount: 400000,
      description: "UPI to CRED Club",
      reference: "670003365480",
    });
    // CRED's mail for the same payment, already confirmed on the card.
    const credit = await alertRow(s, {
      accountId: s.card,
      direction: "credit",
      amount: 400000,
      description: "CRED bill payment to ICICI card",
      reference: null,
      status: "confirmed",
    });
    await db
      .update(financeAccounts)
      .set({ balance: 0 })
      .where(eq(financeAccounts.id, s.card));
    const id = await cardLine(s);

    const paid = await ok(s, "pay_settlement_item", { id });
    expect(paid.data.outcome).toBe("matched");

    const rows = Object.fromEntries(
      (await transactions(s)).map((r) => [r.id, r]),
    );
    expect(rows[debit]).toMatchObject({
      type: "bill_settlement",
      settledAccountId: s.card,
      status: "confirmed",
      categoryId: null,
    });
    expect(rows[credit].status).toBe("ignored");
    // The card was paid down once: ₹4,000 owed, one ₹4,000 payment.
    expect(await balances(s)).toMatchObject({
      [s.bank]: 10000000 - 400000,
      [s.card]: 0,
    });
  });

  it("does not guess between several fits, and links the one chosen", async () => {
    const s = await seed();
    const first = await alertRow(s, { reference: "A" });
    const second = await alertRow(s, { reference: "B" });
    const id = await rentLine(s);

    const asked = await ok(s, "pay_settlement_item", { id });
    expect(asked).toMatchObject({ ok: false, needsChoice: true });
    expect(asked.candidates.map((c: { id: string }) => c.id).sort()).toEqual(
      [first, second].sort(),
    );
    expect((await item(id)).transactionId).toBeNull();

    const chosen = await ok(s, "pay_settlement_item", {
      id,
      transactionId: second,
    });
    expect(chosen.data).toMatchObject({
      outcome: "matched",
      transactionId: second,
    });
    const other = (await transactions(s)).find((r) => r.id === first);
    expect(other?.status).toBe("needs_review");
  });

  it("records a new payment when asked to, whatever is imported", async () => {
    const s = await seed();
    await alertRow(s, { reference: "A" });
    await alertRow(s, { reference: "B" });
    const id = await rentLine(s);
    const paid = await ok(s, "pay_settlement_item", { id, recordNew: true });
    expect(paid.data.outcome).toBe("recorded");
    expect(await transactions(s)).toHaveLength(3);
  });

  it("leaves a different amount or day alone and records its own payment", async () => {
    const s = await seed();
    await alertRow(s, { amount: 2400000 });
    await alertRow(s, {
      occurredAt: new Date(TICKED_AT.getTime() + 4 * 86_400_000),
      reference: "late",
    });
    const id = await rentLine(s);
    const paid = await ok(s, "pay_settlement_item", { id });
    expect(paid.data.outcome).toBe("recorded");
  });

  it("ticks twice at once and still makes one payment", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await Promise.all([
      call(s, "pay_settlement_item", { id }),
      call(s, "pay_settlement_item", { id }),
    ]);
    expect(await transactions(s)).toHaveLength(1);
    expect((await balances(s))[s.bank]).toBe(10000000 - 2360000);
  });
});

describe("an alert that arrives after the tick", () => {
  it("merges into the ticked payment: one row, one balance move", async () => {
    const s = await seed();
    const id = await rentLine(s);
    const paid = await ok(s, "pay_settlement_item", { id });
    expect(paid.data.outcome).toBe("recorded");
    const ticked = paid.data.transactionId;

    const recorded = await importAlert(s);
    expect(recorded).toEqual({ status: "imported", merged: true });

    const rows = await transactions(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: ticked,
      source: "gmail",
      reference: "133546283091",
      counterparty: "DINESH BABU",
      description: "UPI to DINESH BABU",
      status: "confirmed",
      categoryId: s.rent,
    });
    expect(rows[0].emailImportId).not.toBeNull();
    expect(rows[0].occurredAt.toISOString()).toBe("2026-11-30T09:03:00.000Z");
    expect((await balances(s))[s.bank]).toBe(10000000 - 2360000);
    expect((await item(id)).matchedAt).not.toBeNull();

    const sheet = await ok(s, "get_settlement", { month: "2026-11" });
    expect(sheet.items[0]).toMatchObject({
      link: "matched",
      transactionId: ticked,
    });
  });

  it("shows a ticked line as waiting for its alert until it comes", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await ok(s, "pay_settlement_item", { id });
    const sheet = await ok(s, "get_settlement", { month: "2026-11" });
    expect(sheet.items[0].link).toBe("waiting_for_alert");
  });

  it("leaves an alert that fits no ticked line as its own row for review", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await ok(s, "pay_settlement_item", { id });
    const recorded = await importAlert(s, { amount: 2400000, reference: "Z" });
    expect(recorded).toEqual({ status: "imported" });
    expect(await transactions(s)).toHaveLength(2);
  });

  it("does not merge when two ticked lines fit", async () => {
    const s = await seed();
    const a = await rentLine(s);
    const b = await rentLine(s);
    await ok(s, "pay_settlement_item", { id: a });
    await ok(s, "pay_settlement_item", { id: b, recordNew: true });
    expect(await transactions(s)).toHaveLength(2);
    expect(await importAlert(s)).toEqual({ status: "imported" });
    expect(await transactions(s)).toHaveLength(3);
  });

  it("pairs the card's payment-received credit with a ticked card bill", async () => {
    const s = await seed();
    const id = await cardLine(s);
    await ok(s, "pay_settlement_item", { id });
    // The card's mail, imported afterwards.
    const recorded = await importAlert(s, {
      accountId: s.card,
      direction: "credit",
      amount: 400000,
      description: "CRED bill payment to ICICI card",
      reference: null,
    });
    expect(recorded.status).toBe("skipped");
    const credit = (await transactions(s)).find((r) => r.accountId === s.card);
    expect(credit?.status).toBe("ignored");
    expect((await balances(s))[s.card]).toBe(0);
  });
});

describe("undoing a ticked line", () => {
  it("deletes the payment the tick recorded", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await ok(s, "pay_settlement_item", { id });
    await ok(s, "undo_settlement_item", { id });
    expect(await transactions(s)).toHaveLength(0);
    expect((await balances(s))[s.bank]).toBe(10000000);
    expect((await item(id)).transactionId).toBeNull();
  });

  it("keeps the bank's own transaction, unlinked and back in review", async () => {
    const s = await seed();
    const alertId = await alertRow(s);
    const id = await rentLine(s);
    await ok(s, "pay_settlement_item", { id });
    await ok(s, "undo_settlement_item", { id });

    const [row] = await transactions(s);
    expect(row).toMatchObject({
      id: alertId,
      status: "needs_review",
      type: "transaction",
      categoryId: null,
      reference: "133546283091",
    });
    expect((await balances(s))[s.bank]).toBe(10000000);
    const line = await item(id);
    expect(line.transactionId).toBeNull();
    expect(line.matchedAt).toBeNull();
  });

  it("reopens the card credit it paired", async () => {
    const s = await seed();
    await alertRow(s, { amount: 400000, description: "UPI to CRED Club" });
    const credit = await alertRow(s, {
      accountId: s.card,
      direction: "credit",
      amount: 400000,
      description: "CRED bill payment to ICICI card",
      reference: null,
    });
    const id = await cardLine(s);
    await ok(s, "pay_settlement_item", { id });
    expect((await transactions(s)).find((r) => r.id === credit)?.status).toBe(
      "ignored",
    );
    await ok(s, "undo_settlement_item", { id });
    expect((await transactions(s)).find((r) => r.id === credit)?.status).toBe(
      "needs_review",
    );
  });

  it("deletes a merged line's row no more: it is the bank's, so it goes to review", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await ok(s, "pay_settlement_item", { id });
    await importAlert(s);
    await ok(s, "undo_settlement_item", { id });
    const rows = await transactions(s);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("needs_review");
    expect(rows[0].reference).toBe("133546283091");
  });
});

describe("starting the next cycle", () => {
  it("carries last cycle's fixed payments and card bills forward", async () => {
    const s = await seed();
    await rentLine(s);
    await cardLine(s);
    await ok(s, "start_settlement", {
      month: "2026-12",
      periodStart: "2026-12-31T12:00",
    });
    const sheet = await ok(s, "get_settlement", { month: "2026-12" });
    const byName = Object.fromEntries(
      sheet.items.map((i: { name: string }) => [i.name, i]),
    );
    expect(byName["House rent"]).toMatchObject({
      section: "bills",
      type: "transaction",
      amount: 23600,
      link: "pending",
    });
    // A card bill starts at what the card owes now, not last month's figure.
    expect(byName.Card).toMatchObject({
      type: "bill_settlement",
      amount: 4000,
      link: "pending",
    });
  });

  it("leaves a line switched off from repeating behind, and keeps the rest", async () => {
    const s = await seed();
    const rent = await rentLine(s);
    const gift = await ok(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Wedding gift",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      amount: 5000,
      repeats: false,
    });
    expect((await item(gift.data.id)).repeats).toBe(false);
    expect((await item(rent)).repeats).toBe(true);

    await ok(s, "start_settlement", {
      month: "2026-12",
      periodStart: "2026-12-31T12:00",
    });
    const sheet = await ok(s, "get_settlement", { month: "2026-12" });
    const names = sheet.items.map((i: { name: string }) => i.name);
    expect(names).toContain("House rent");
    expect(names).not.toContain("Wedding gift");
  });

  it("keeps the flag when an edit leaves it out, and changes it when sent", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await ok(s, "edit_settlement_item", { id, repeats: false });
    await ok(s, "edit_settlement_item", { id, amount: 24000 });
    expect((await item(id)).repeats).toBe(false);
    await ok(s, "edit_settlement_item", { id, repeats: true });
    expect((await item(id)).repeats).toBe(true);
    const sheet = await ok(s, "get_settlement", { month: "2026-11" });
    expect(sheet.items[0].repeats).toBe(true);
  });
});
