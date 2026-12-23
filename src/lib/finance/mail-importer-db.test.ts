import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeEmailImports,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newFinanceAccountId,
  newFinanceEmailImportId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { recordedLeg } from "./mail-importer";

const PAID_AT = new Date("2026-10-30T06:08:00Z");

/** An owner with a bank account and a card paid from it by a settlement. */
async function seedPayment() {
  const owner = randomUUID();
  await db
    .insert(user)
    .values({ id: owner, name: "Test User", email: `${owner}@example.com` });
  const bank = newFinanceAccountId();
  const card = newFinanceAccountId();
  await db.insert(financeAccounts).values([
    { id: bank, userId: owner, type: "savings", name: "Salary" },
    { id: card, userId: owner, type: "credit_card", name: "Card" },
  ]);
  await db.insert(financeTransactions).values({
    id: newFinanceTransactionId(),
    userId: owner,
    accountId: bank,
    settledAccountId: card,
    type: "bill_settlement",
    direction: "debit",
    amount: 7010951,
    occurredAt: PAID_AT,
    description: "Card",
  });
  return { owner, bank, card };
}

function email(
  accountId: string,
  direction: "debit" | "credit",
  extra: { amount?: number; at?: Date; reference?: string } = {},
) {
  return {
    id: newFinanceTransactionId(),
    userId: "",
    accountId,
    type: "transaction" as const,
    direction,
    amount: extra.amount ?? 7010951,
    occurredAt: extra.at ?? new Date("2026-10-30T06:09:00Z"),
    description: "From an email",
    reference: extra.reference ?? null,
    currency: "INR",
  };
}

const check = async (owner: string, row: ReturnType<typeof email>) =>
  (await db.transaction((tx) =>
    recordedLeg(tx, owner, { ...row, userId: owner }),
  )) !== null;

/**
 * A settlement's paid card bill is one payment; the bank's debit alert and
 * the card's "payment received" email are that payment again.
 */
describe("recordedLeg", () => {
  it("matches both legs of a recorded bill payment", async () => {
    const { owner, bank, card } = await seedPayment();
    expect(await check(owner, email(bank, "debit"))).toBe(true);
    expect(await check(owner, email(card, "credit"))).toBe(true);
  });

  it("leaves other amounts, days and directions alone", async () => {
    const { owner, bank, card } = await seedPayment();
    expect(await check(owner, email(bank, "debit", { amount: 64900 }))).toBe(
      false,
    );
    expect(
      await check(
        owner,
        email(bank, "debit", { at: new Date("2026-10-31T09:00:00Z") }),
      ),
    ).toBe(false);
    // Money arriving on the bank account is not the payment leaving it.
    expect(await check(owner, email(bank, "credit"))).toBe(false);
    expect(await check(owner, email(card, "debit"))).toBe(false);
  });

  it("keeps a debit when the recorded one came from another email", async () => {
    const owner = randomUUID();
    await db
      .insert(user)
      .values({ id: owner, name: "Test User", email: `${owner}@example.com` });
    const bank = newFinanceAccountId();
    const other = newFinanceAccountId();
    await db.insert(financeAccounts).values([
      { id: bank, userId: owner, type: "savings", name: "Salary" },
      { id: other, userId: owner, type: "savings", name: "Savings" },
    ]);
    const importId = newFinanceEmailImportId();
    await db.insert(financeEmailImports).values({
      id: importId,
      userId: owner,
      gmailMessageId: randomUUID(),
      receivedAt: PAID_AT,
      status: "imported",
    });
    // An earlier transfer of the same amount, read from its own email.
    await db.insert(financeTransactions).values({
      id: newFinanceTransactionId(),
      userId: owner,
      accountId: bank,
      settledAccountId: other,
      type: "transfer",
      direction: "debit",
      amount: 7010951,
      occurredAt: PAID_AT,
      description: "Transfer",
      source: "gmail",
      emailImportId: importId,
    });
    expect(await check(owner, email(bank, "debit"))).toBe(false);
    expect(await check(owner, email(other, "credit"))).toBe(true);
  });

  it("keeps a payment with a different bank reference", async () => {
    const { owner, bank } = await seedPayment();
    await db
      .update(financeTransactions)
      .set({ reference: "111" })
      .where(eq(financeTransactions.userId, owner));
    expect(await check(owner, email(bank, "debit", { reference: "222" }))).toBe(
      false,
    );
    expect(await check(owner, email(bank, "debit", { reference: "111" }))).toBe(
      true,
    );
  });
});
