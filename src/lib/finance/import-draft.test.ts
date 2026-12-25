import { describe, expect, it } from "vitest";
import { type DraftContext, type DraftFigures, draftRow } from "./import-draft";

type Account = DraftContext["accounts"][number];

const BANK: Account = {
  id: "acc-bank",
  name: "Salary",
  type: "savings",
  last4: "1234",
  balance: 500000,
  dueDay: null,
  statementDay: null,
  billMarkedPaid: null,
  limitGroupId: null,
  institutionName: "Example Bank",
};

const CARD: Account = {
  id: "acc-card",
  name: "Everyday card",
  type: "credit_card",
  last4: "4242",
  balance: 0,
  dueDay: null,
  statementDay: null,
  billMarkedPaid: null,
  limitGroupId: null,
  institutionName: "Example Bank",
};

const OCCURRED_AT = new Date("2026-12-10T06:30:00Z");

function contextFor(
  accounts: Account[],
  dueFacts: DraftContext["dueFacts"] = [],
): DraftContext {
  return {
    accounts,
    instruments: [],
    typeOf: new Map(accounts.map((a) => [a.id, a.type])),
    cardAccounts: accounts.filter((a) => a.type === "credit_card"),
    dueFacts,
  };
}

const FIGURES: DraftFigures = {
  amount: 150000,
  currency: "INR",
  direction: "debit",
  occurredAt: OCCURRED_AT,
  description: "UPI to Asha Sample",
  counterparty: "Asha Sample",
  reference: "UPI-100200",
  balanceAfter: 350000,
};

describe("draftRow", () => {
  it("builds an ordinary debit as spending waiting for review", () => {
    const draft = draftRow({
      ownerId: "owner-1",
      context: contextFor([BANK, CARD]),
      source: "gmail",
      match: { accountId: "acc-bank", instrumentId: null },
      figures: FIGURES,
      text: "Rs 1500.00 debited to Asha Sample.",
    });
    const { id, ...row } = draft.row;

    expect(id).toBeTruthy();
    expect(draft.card).toEqual({ kind: "ordinary" });
    expect(row).toEqual({
      userId: "owner-1",
      accountId: "acc-bank",
      instrumentId: null,
      type: "transaction",
      settledAccountId: null,
      notes: null,
      direction: "debit",
      amount: 150000,
      occurredAt: OCCURRED_AT,
      description: "UPI to Asha Sample",
      counterparty: "Asha Sample",
      reference: "UPI-100200",
      balanceAfter: 350000,
      status: "needs_review",
      source: "gmail",
      currency: "INR",
    });
  });

  it("builds a bank debit that pays a known card as a bill settlement", () => {
    const draft = draftRow({
      ownerId: "owner-1",
      context: contextFor(
        [BANK, CARD],
        [{ cardId: "acc-card", remaining: 150000, billed: 150000 }],
      ),
      source: "gmail",
      match: { accountId: "acc-bank", instrumentId: null },
      figures: {
        ...FIGURES,
        description: "UPI to CRED Club",
        counterparty: "CRED Club",
      },
      text: "Your payment of Rs 1500.00 to CRED Club was made.",
    });
    const { id, ...row } = draft.row;

    expect(id).toBeTruthy();
    expect(draft.card).toEqual({
      kind: "card-bill",
      payee: "CRED",
      cardId: "acc-card",
    });
    expect(row).toEqual({
      userId: "owner-1",
      accountId: "acc-bank",
      instrumentId: null,
      type: "bill_settlement",
      settledAccountId: "acc-card",
      notes: "Card bill payment (CRED).",
      direction: "debit",
      amount: 150000,
      occurredAt: OCCURRED_AT,
      description: "UPI to CRED Club",
      counterparty: "CRED Club",
      reference: "UPI-100200",
      balanceAfter: 350000,
      status: "needs_review",
      source: "gmail",
      currency: "INR",
    });
  });

  it("keeps a card bill payment whose card can't be told as a transaction", () => {
    const draft = draftRow({
      ownerId: "owner-1",
      context: contextFor([BANK, CARD], []),
      source: "gmail",
      match: { accountId: "acc-bank", instrumentId: null },
      figures: {
        ...FIGURES,
        description: "UPI to CRED Club",
        counterparty: "CRED Club",
      },
      text: "Your payment of Rs 1500.00 to CRED Club was made.",
    });
    const { id, ...row } = draft.row;

    expect(id).toBeTruthy();
    expect(draft.card).toEqual({
      kind: "card-bill",
      payee: "CRED",
      cardId: null,
    });
    expect(row).toEqual({
      userId: "owner-1",
      accountId: "acc-bank",
      instrumentId: null,
      type: "transaction",
      settledAccountId: null,
      notes:
        "Looks like a card bill payment (CRED). Choose the card it paid to record it as a bill payment.",
      direction: "debit",
      amount: 150000,
      occurredAt: OCCURRED_AT,
      description: "UPI to CRED Club",
      counterparty: "CRED Club",
      reference: "UPI-100200",
      balanceAfter: 350000,
      status: "needs_review",
      source: "gmail",
      currency: "INR",
    });
  });

  it("notes a card's own payment-received credit as a bill payment arriving", () => {
    const draft = draftRow({
      ownerId: "owner-1",
      context: contextFor([BANK, CARD]),
      source: "gmail",
      match: { accountId: "acc-card", instrumentId: null },
      figures: {
        ...FIGURES,
        direction: "credit",
        description: "Payment received, thank you",
        counterparty: null,
      },
      text: "Payment received on your card. Thank you.",
    });
    const { id, ...row } = draft.row;

    expect(id).toBeTruthy();
    expect(draft.card).toEqual({ kind: "card-credit" });
    expect(row).toEqual({
      userId: "owner-1",
      accountId: "acc-card",
      instrumentId: null,
      type: "transaction",
      settledAccountId: null,
      notes:
        "Looks like a bill payment arriving on this card. It pairs with the bank payment when that is recorded; do not count it as a refund.",
      direction: "credit",
      amount: 150000,
      occurredAt: OCCURRED_AT,
      description: "Payment received, thank you",
      counterparty: null,
      reference: "UPI-100200",
      balanceAfter: 350000,
      status: "needs_review",
      source: "gmail",
      currency: "INR",
    });
  });

  it("carries the statement source through", () => {
    const draft = draftRow({
      ownerId: "owner-1",
      context: contextFor([BANK, CARD]),
      source: "statement",
      match: { accountId: "acc-bank", instrumentId: null },
      figures: FIGURES,
      text: "Statement line: UPI to Asha Sample.",
    });
    const { id, ...row } = draft.row;

    expect(id).toBeTruthy();
    expect(row).toEqual({
      userId: "owner-1",
      accountId: "acc-bank",
      instrumentId: null,
      type: "transaction",
      settledAccountId: null,
      notes: null,
      direction: "debit",
      amount: 150000,
      occurredAt: OCCURRED_AT,
      description: "UPI to Asha Sample",
      counterparty: "Asha Sample",
      reference: "UPI-100200",
      balanceAfter: 350000,
      status: "needs_review",
      source: "statement",
      currency: "INR",
    });
  });
});
