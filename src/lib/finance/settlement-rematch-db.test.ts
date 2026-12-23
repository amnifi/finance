import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { replaceUserApps } from "@/lib/app-access";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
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
import { lockPayments } from "./settlement-link";
import { foldAlertIntoTick, rematchTickedLines } from "./settlement-rematch";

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

const ignoredAlert = (
  s: Seeded,
  extra: Partial<typeof financeTransactions.$inferInsert> = {},
) => alertRow(s, { status: "ignored", ...extra });

async function tick(s: Seeded, id: string) {
  const paid = await ok(s, "pay_settlement_item", { id });
  return paid;
}

describe("rematchTickedLines", () => {
  it("links a ticked line to an ignored alert, folding it into one row", async () => {
    const s = await seed();
    const lineId = await rentLine(s);
    await tick(s, lineId);
    const before = await balances(s);
    const alert = await ignoredAlert(s);

    const done = await rematchTickedLines(new Date(), s.ownerId);

    expect(done.filter((d) => d.itemId === lineId)).toHaveLength(1);
    const line = await item(lineId);
    expect(line.matchedAt).not.toBeNull();
    const rows = await transactions(s);
    const kept = rows.find((r) => r.id === line.transactionId);
    expect(kept?.reference).toBe("133546283091");
    expect(kept?.source).toBe("gmail");
    expect(kept?.description).toBe("UPI to DINESH BABU");
    const folded = rows.find((r) => r.id === alert);
    expect(folded?.status).toBe("ignored");
    expect(folded?.reference).toBeNull();
    expect(folded?.notes).toContain(kept?.id);
    // One real payment, balances untouched.
    expect(await balances(s)).toEqual(before);
    const audit = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetId, lineId));
    expect(audit.map((a) => a.action)).toContain(
      "finance.settlement.item.rematched",
    );

    // Running again changes nothing.
    expect(
      (await rematchTickedLines(new Date(), s.ownerId)).filter(
        (d) => d.itemId === lineId,
      ),
    ).toHaveLength(0);
  });

  it("leaves alerts that are too far in time or amount, or already linked", async () => {
    const s = await seed();
    const lineId = await rentLine(s);
    await tick(s, lineId);
    await ignoredAlert(s, {
      occurredAt: new Date(TICKED_AT.getTime() + 5 * 86_400_000),
      reference: "far-in-time",
    });
    await ignoredAlert(s, {
      amount: 2360000 + 5000,
      reference: "far-in-amount",
    });

    const done = await rematchTickedLines(new Date(), s.ownerId);

    expect(done.filter((d) => d.itemId === lineId)).toHaveLength(0);
    expect((await item(lineId)).matchedAt).toBeNull();
  });

  it("does not guess between two equally near ignored alerts", async () => {
    const s = await seed();
    const lineId = await rentLine(s);
    await tick(s, lineId);
    await ignoredAlert(s, { reference: "one" });
    await ignoredAlert(s, { reference: "two" });

    const done = await rematchTickedLines(new Date(), s.ownerId);

    expect(done.filter((d) => d.itemId === lineId)).toHaveLength(0);
  });
});

describe("find and link a bank alert by hand", () => {
  it("lists nearby payments nearest amount first and links the chosen one", async () => {
    const s = await seed();
    const lineId = await rentLine(s);
    await tick(s, lineId);
    const before = await balances(s);
    const far = await ignoredAlert(s, {
      amount: 2360000 + 5000,
      reference: "r-far",
      occurredAt: new Date(TICKED_AT.getTime() + 4 * 86_400_000),
    });
    const near = await ignoredAlert(s, {
      amount: 2360000 + 100,
      reference: "r-near",
      occurredAt: new Date(TICKED_AT.getTime() + 2 * 86_400_000),
    });
    // Out of range: a different account and a week and a half away.
    await ignoredAlert(s, {
      accountId: s.card,
      reference: "other-account",
    });
    await ignoredAlert(s, {
      reference: "too-late",
      occurredAt: new Date(TICKED_AT.getTime() + 10 * 86_400_000),
    });

    const line = (
      await ok(s, "get_settlement", { month: "2026-11" })
    ).items.find((i: { id: string }) => i.id === lineId);
    expect(line.link).toBe("waiting_for_alert");
    expect(line.noBankAlert).toBe(true);

    const found = await ok(s, "find_bank_alerts", { id: lineId });
    expect(
      found.candidates.map((c: { transactionId: string }) => c.transactionId),
    ).toEqual([near, far]);
    expect(found.candidates[0].ignored).toBe(true);
    expect(found.candidates[0].differenceRupees).toBe(1);

    await ok(s, "link_bank_alert", { id: lineId, transactionId: far });

    const linked = await item(lineId);
    expect(linked.matchedAt).not.toBeNull();
    expect(linked.amount).toBe(2365000);
    const rows = await transactions(s);
    const kept = rows.find((r) => r.id === linked.transactionId);
    expect(kept?.reference).toBe("r-far");
    // The ticked row moved ₹50 more out of the bank, once.
    expect((await balances(s))[s.bank]).toBe(before[s.bank] - 5000);
    // Linking again is refused, and the line is no longer a candidate list.
    const again = await call(s, "link_bank_alert", {
      id: lineId,
      transactionId: near,
    });
    expect(again.error).toBe(true);
    expect(
      (await ok(s, "find_bank_alerts", { id: lineId })).candidates,
    ).toEqual([]);
  });
});

describe("alerts are spent once and only genuine imports are offered", () => {
  it("a folded alert never matches a second payment, in the sweep or by hand", async () => {
    const s = await seed();
    const first = await rentLine(s);
    await tick(s, first);
    const alert = await ignoredAlert(s);
    await rematchTickedLines(new Date(), s.ownerId);
    const [spent] = (await transactions(s)).filter((r) => r.id === alert);
    expect(spent.mergedInto).not.toBeNull();

    // A second ticked line of the same amount and day.
    const second = await call(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Second rent",
      type: "transaction",
      accountId: s.bank,
      categoryId: s.rent,
      amount: 23600,
    });
    const secondId = JSON.parse(second.content).data.id as string;
    await ok(s, "edit_settlement_item", { id: secondId, paidAt: TICKED });
    await tick(s, secondId);

    const done = await rematchTickedLines(new Date(), s.ownerId);
    expect(done.filter((d) => d.itemId === secondId)).toHaveLength(0);
    expect((await item(secondId)).matchedAt).toBeNull();
    const found = await ok(s, "find_bank_alerts", { id: secondId });
    expect(found.candidates).toEqual([]);
    const refused = await call(s, "link_bank_alert", {
      id: secondId,
      transactionId: alert,
    });
    expect(refused.error).toBe(true);
  });

  it("find never offers hand-recorded spending or a categorised row", async () => {
    const s = await seed();
    const lineId = await rentLine(s);
    await tick(s, lineId);
    // The owner's own confirmed expense, no mail import behind it.
    const mine = newFinanceTransactionId();
    await db.insert(financeTransactions).values({
      id: mine,
      userId: s.ownerId,
      accountId: s.bank,
      type: "transaction",
      direction: "debit",
      amount: 2360000,
      occurredAt: TICKED_AT,
      description: "Groceries",
      categoryId: s.rent,
      status: "confirmed",
      source: "manual",
    });
    // A mail import the owner already filed under a category.
    const filed = await alertRow(s, {
      status: "confirmed",
      categoryId: s.rent,
      reference: "filed",
    });
    const genuine = await alertRow(s, { reference: "genuine" });

    const found = await ok(s, "find_bank_alerts", { id: lineId });
    expect(
      found.candidates.map((c: { transactionId: string }) => c.transactionId),
    ).toEqual([genuine]);
    for (const id of [mine, filed]) {
      const refused = await call(s, "link_bank_alert", {
        id: lineId,
        transactionId: id,
      });
      expect(refused.error).toBe(true);
    }
    const rows = await transactions(s);
    expect(rows.find((r) => r.id === mine)?.status).toBe("confirmed");
    expect(rows.find((r) => r.id === filed)?.status).toBe("confirmed");
  });

  it("a tick does not convert a confirmed row filed under another category", async () => {
    const s = await seed();
    const other = newFinanceCategoryId();
    await db.insert(financeCategories).values({
      id: other,
      userId: s.ownerId,
      name: "Groceries",
      kind: "expense",
    });
    const mine = newFinanceTransactionId();
    await db.insert(financeTransactions).values({
      id: mine,
      userId: s.ownerId,
      accountId: s.bank,
      type: "transaction",
      direction: "debit",
      amount: 2360000,
      occurredAt: TICKED_AT,
      description: "Groceries",
      categoryId: other,
      status: "confirmed",
      source: "manual",
    });
    const lineId = await rentLine(s);
    await tick(s, lineId);
    const line = await item(lineId);
    expect(line.transactionId).not.toBe(mine);
    const kept = (await transactions(s)).find((r) => r.id === mine);
    expect(kept?.categoryId).toBe(other);
  });
});

describe("undo decides under the payment locks", () => {
  it("unlinks, not deletes, a row a merge claimed while the undo waited", async () => {
    const s = await seed();
    const lineId = await rentLine(s);
    await tick(s, lineId);
    const before = await balances(s);
    const alert = await ignoredAlert(s);
    const tickedId = (await item(lineId)).transactionId as string;

    let release: () => void = () => {};
    let merged: () => void = () => {};
    const mergedP = new Promise<void>((r) => {
      merged = r;
    });
    const holder = db.transaction(async (tx) => {
      await lockPayments(tx, s.ownerId, s.bank);
      await foldAlertIntoTick(tx, s.ownerId, lineId, alert, new Date());
      merged();
      await new Promise<void>((r) => {
        release = r;
      });
    });
    await mergedP;
    // The undo starts now: it has read the line as unmatched and waits.
    const undo = call(s, "undo_settlement_item", { id: lineId });
    await new Promise((r) => setTimeout(r, 300));
    release();
    await holder;
    const answer = await undo;
    expect(answer.error, answer.content).toBe(false);

    const row = (await transactions(s)).find((r) => r.id === tickedId);
    // The bank's payment survives, back in review.
    expect(row).toBeDefined();
    expect(row?.status).toBe("needs_review");
    expect(row?.reference).toBe("133546283091");
    const line = await item(lineId);
    expect(line.transactionId).toBeNull();
    expect(line.matchedAt).toBeNull();
    expect(await balances(s)).toEqual({
      ...before,
      [s.bank]: before[s.bank] + 2360000,
    });
  });
});

describe("undoing a line that was done without a payment", () => {
  it("turns recording back on, so the next tick records a payment", async () => {
    const s = await seed();
    const lineId = await rentLine(s);
    await db
      .update(financeSettlementItems)
      .set({ recordTransaction: false })
      .where(eq(financeSettlementItems.id, lineId));
    const doneAnswer = await tick(s, lineId);
    expect(doneAnswer.data.outcome).toBe("done");
    expect((await item(lineId)).doneAt).not.toBeNull();

    await ok(s, "undo_settlement_item", { id: lineId });
    const undone = await item(lineId);
    expect(undone.doneAt).toBeNull();
    expect(undone.recordTransaction).toBe(true);

    const again = await tick(s, lineId);
    expect(again.data.outcome).toBe("recorded");
    expect((await item(lineId)).transactionId).not.toBeNull();
  });
});
