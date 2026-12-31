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
import { describeCall, runTool } from "./assistant-tools";
import { identity, rpc } from "./mcp-test-client";
import { lockPayments } from "./settlement-link";
import { foldAlertIntoTick, rematchTickedLines } from "./settlement-rematch";

vi.mock("@/lib/auth", () => ({
  auth: {},
  mcpResource: "http://localhost:3000/api/mcp",
}));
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

describe("Settlement transaction browser", () => {
  it("browses across dates and sources, checks eligibility, and replaces the tick once", async () => {
    const s = await seed(),
      other = await seed();
    const id = await rentLine(s);
    await tick(s, id);
    const paymentId = (await item(id)).transactionId;
    const transactionId = await ignoredAlert(s, {
      source: "statement",
      emailImportId: null,
      occurredAt: new Date("2026-09-10T12:00Z"),
      amount: 12345,
    });
    const wrong = await alertRow(s, { accountId: s.card });
    const foreign = await alertRow(other);
    const all = await ok(s, "browse_settlement_transactions", {
      id,
      dir: "asc",
      account: "",
      amount: "",
    });
    expect(all.transactions).toMatchObject([
      { id: transactionId, status: "ignored", reason: null },
      { id: wrong, reason: "Different paying account" },
      { id: paymentId, reason: "Current settlement payment" },
    ]);
    const page = await ok(s, "browse_settlement_transactions", {
      id,
      source: "statement",
      amount: "120-125",
      from: "2026-09-10",
      until: "2026-09-10",
      account: s.bank,
    });
    expect(page.payment.id).toBe(paymentId);
    expect(page.transactions).toMatchObject([
      { id: transactionId, reason: null, amount: 123.45 },
    ]);
    const approval = await describeCall(
      "link_settlement_transaction",
      { id, paymentId, transactionId },
      s.ownerId,
    );
    expect(approval.details.map((d) => d.value)).toEqual([
      "House rent · ₹23600",
      expect.stringContaining("House rent · ₹23600"),
      expect.stringContaining("UPI to DINESH BABU · ₹123.45"),
    ]);
    for (const candidate of ["   ", paymentId, wrong, foreign]) {
      expect(
        (
          await call(s, "link_settlement_transaction", {
            id,
            paymentId,
            transactionId: candidate,
          })
        ).error,
      ).toBe(true);
    }
    await ok(s, "link_settlement_transaction", {
      id,
      paymentId,
      transactionId,
    });
    expect(await item(id)).toMatchObject({
      transactionId,
      amount: 12345,
      matchedAt: expect.any(Date),
    });
    expect((await balances(s))[s.bank]).toBe(10000000 - 12345);
    expect(
      (await transactions(s)).filter((r) => r.status === "confirmed"),
    ).toMatchObject([
      { id: transactionId, categoryId: s.rent, source: "statement" },
    ]);
    expect(
      (
        await call(s, "link_settlement_transaction", {
          id,
          paymentId,
          transactionId,
        })
      ).error,
    ).toBe(true);
  });
  it("allows only one link when automatic and manual matching race", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await tick(s, id);
    const paymentId = (await item(id)).transactionId;
    const transactionId = await ignoredAlert(s);
    const before = await balances(s);
    const [automatic, manual] = await Promise.all([
      db.transaction((tx) =>
        foldAlertIntoTick(tx, s.ownerId, id, transactionId, new Date()),
      ),
      call(s, "link_settlement_transaction", { id, paymentId, transactionId }),
    ]);
    expect(manual.error).toBe(Boolean(automatic));
    if (manual.error) expect(manual.content).toContain("no longer waiting");
    expect((await item(id)).transactionId).toBe(
      automatic ? paymentId : transactionId,
    );
    expect(
      (await transactions(s)).filter((r) => r.status === "confirmed"),
    ).toHaveLength(1);
    expect(await balances(s)).toEqual(before);
  });
  it("starts with the exact bill amount and payer, and clears either or both filters", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await tick(s, id);
    const exact = await ignoredAlert(s, { reference: "exact" });
    const other = await alertRow(s, { reference: "other", accountId: s.card });
    const near = await alertRow(s, { reference: "near", amount: 2360001 });
    const browse = async (filters: Record<string, string>) =>
      (
        await ok(s, "browse_settlement_transactions", { id, ...filters })
      ).transactions.map((r: { id: string }) => r.id);
    expect(await browse({})).toEqual([exact]);
    expect(await browse({ account: "" })).toEqual(
      expect.arrayContaining([other, exact]),
    );
    expect(await browse({ account: "" })).not.toContain(near);
    expect(await browse({ amount: "" })).toContain(near);
    expect(await browse({ amount: "" })).not.toContain(other);
    expect(await browse({ account: "", amount: "" })).toHaveLength(4);
  });

  it("prefills and saves the selected card bill without retyping payment fields", async () => {
    const s = await seed();
    const id = (
      await ok(s, "add_settlement_item", {
        settlementId: s.settlementId,
        section: "bills",
        name: "Visa bill",
        type: "bill_settlement",
        accountId: s.bank,
        toAccountId: s.card,
        amount: 1004.32,
        notes: "December statement",
      })
    ).data.id;
    await ok(s, "edit_settlement_item", { id, paidAt: TICKED });
    await tick(s, id);
    const before = await balances(s);
    const { payment } = await ok(s, "browse_settlement_transactions", { id });
    expect(payment).toMatchObject({
      account: "Bank",
      plan: "Card",
      amount: 1004.32,
      at: TICKED,
      description: "Visa bill",
      payee: "Visa bill",
      notes: "December statement",
      reference: null,
    });
    await ok(s, "create_settlement_transaction", { id, paymentId: payment.id });
    expect(await transactions(s)).toMatchObject([
      {
        id: payment.id,
        amount: 100432,
        occurredAt: TICKED_AT,
        description: "Visa bill",
        counterparty: "Visa bill",
        notes: "December statement",
        reference: null,
        accountId: s.bank,
        settledAccountId: s.card,
      },
    ]);
    expect(await balances(s)).toEqual(before);
  });

  it("completes a manual payment without double posting and rejects duplicate references", async () => {
    const s = await seed();
    const id = await rentLine(s);
    await tick(s, id);
    const paymentId = (await item(id)).transactionId;
    await ignoredAlert(s, { reference: "used" });
    const input = {
      id,
      paymentId,
      amount: 250.01,
      description: "House rent",
      at: TICKED,
      payee: "Owner",
    };
    expect(
      (
        await call(s, "create_settlement_transaction", {
          ...input,
          reference: "used",
        })
      ).error,
    ).toBe(true);
    expect((await item(id)).matchedAt).toBeNull();
    await ok(s, "create_settlement_transaction", {
      ...input,
      reference: "new",
    });
    expect((await balances(s))[s.bank]).toBe(10000000 - 25001);
    expect(
      (await transactions(s)).filter((r) => r.status === "confirmed"),
    ).toMatchObject([
      {
        id: paymentId,
        reference: "new",
        amount: 25001,
        counterparty: "Owner",
        occurredAt: TICKED_AT,
      },
    ]);
    expect((await item(id)).matchedAt).not.toBeNull();
    await ok(s, "undo_settlement_item", { id });
    expect((await balances(s))[s.bank]).toBe(10000000);
  });
});

it("links a confirmed debit to a card bill through MCP with one posting on each account", async () => {
  const s = await seed();
  identity.sub = s.ownerId;
  const { tools } = await rpc("tools/list");
  for (const [name, readOnlyHint] of [
    ["browse_settlement_transactions", true],
    ["link_settlement_transaction", false],
    ["create_settlement_transaction", false],
  ]) {
    expect(tools).toContainEqual(
      expect.objectContaining({
        name,
        annotations: expect.objectContaining({
          readOnlyHint,
          ...(!readOnlyHint ? { destructiveHint: true } : {}),
        }),
      }),
    );
  }
  const id = (
    await ok(s, "add_settlement_item", {
      settlementId: s.settlementId,
      section: "bills",
      name: "Card bill",
      type: "bill_settlement",
      accountId: s.bank,
      toAccountId: s.card,
      amount: 1004.32,
    })
  ).data.id;
  await tick(s, id);
  await ok(s, "save_transaction", {
    accountId: s.bank,
    direction: "debit",
    type: "transaction",
    amount: 1100.25,
    description: "Card payment",
    reference: "test-card",
    categoryId: s.rent,
  });
  const read = await rpc("tools/call", {
    name: "browse_settlement_transactions",
    arguments: { id, source: "manual", category: s.rent, amount: "" },
  });
  expect(read.isError).toBe(false);
  const { payment, transactions: rows } = JSON.parse(read.content[0].text);
  expect(rows).toMatchObject([{ amount: 1100.25, reason: null }]);
  const transactionId = rows[0].id;
  const write = await rpc("tools/call", {
    name: "link_settlement_transaction",
    arguments: { id, paymentId: payment.id, transactionId },
  });
  expect(write.isError, write.content[0].text).toBe(false);
  expect(await balances(s)).toEqual({
    [s.bank]: 10000000 - 110025,
    [s.card]: 400000 - 110025,
  });
  expect(
    (await transactions(s)).find((r) => r.id === transactionId),
  ).toMatchObject({
    type: "bill_settlement",
    settledAccountId: s.card,
    categoryId: null,
  });
  expect(
    await db.select().from(auditLogs).where(eq(auditLogs.targetId, id)),
  ).toContainEqual(
    expect.objectContaining({
      actorId: s.ownerId,
      action: "finance.settlement.item.transaction_linked",
    }),
  );
});
