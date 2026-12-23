import { describe, expect, it } from "vitest";
import { isCardPaymentCredit } from "./card-payments";
import {
  type CardCredit,
  cardSideOf,
  DAY_MS,
  findMatches,
  findSuggestions,
  findTicksFor,
  linkState,
  type PaymentPlan,
  type PaymentRow,
  suggestTolerance,
} from "./settlement-match";

const AT = new Date("2026-11-30T09:06:00Z");

const plan: PaymentPlan = {
  accountId: "bank",
  type: "transaction",
  targetAccountIds: [],
  amount: 2360000,
  at: AT,
};

const row = (extra: Partial<PaymentRow> = {}): PaymentRow => ({
  id: "t1",
  accountId: "bank",
  settledAccountId: null,
  type: "transaction",
  direction: "debit",
  amount: 2360000,
  currency: "INR",
  occurredAt: new Date(AT.getTime() + 60_000),
  status: "needs_review",
  linked: false,
  ...extra,
});

describe("findMatches", () => {
  it("matches the same account, amount and day", () => {
    expect(findMatches(plan, [row()]).map((r) => r.id)).toEqual(["t1"]);
  });

  it("matches a confirmed row too", () => {
    expect(findMatches(plan, [row({ status: "confirmed" })])).toHaveLength(1);
  });

  it("links only an amount exact to the paisa; any difference is a suggestion", () => {
    expect(findMatches(plan, [row({ amount: 2360000 })])).toHaveLength(1);
    expect(findMatches(plan, [row({ amount: 2360001 })])).toEqual([]);
    expect(findMatches(plan, [row({ amount: 2359999 })])).toEqual([]);
    expect(findMatches(plan, [row({ amount: 2360100 })])).toEqual([]);
    const near = findSuggestions(plan, [row({ amount: 2360001 })]);
    expect(near.map((r) => r.kind)).toEqual(["near"]);
  });

  it("includes the edges of the three day window and not beyond", () => {
    const at = (ms: number) => row({ occurredAt: new Date(AT.getTime() + ms) });
    expect(findMatches(plan, [at(3 * DAY_MS)])).toHaveLength(1);
    expect(findMatches(plan, [at(-3 * DAY_MS)])).toHaveLength(1);
    expect(findMatches(plan, [at(3 * DAY_MS + 1)])).toEqual([]);
    expect(findMatches(plan, [at(-3 * DAY_MS - 1)])).toEqual([]);
  });

  it("leaves a row already linked to a line", () => {
    expect(findMatches(plan, [row({ linked: true })])).toEqual([]);
  });

  it("leaves a different paying account, a credit and an ignored row", () => {
    expect(findMatches(plan, [row({ accountId: "other" })])).toEqual([]);
    expect(findMatches(plan, [row({ direction: "credit" })])).toEqual([]);
    expect(findMatches(plan, [row({ status: "ignored" })])).toEqual([]);
  });

  it("leaves a payment in another currency", () => {
    expect(findMatches(plan, [row({ currency: "USD" })])).toEqual([]);
  });

  it("returns every candidate, closest first, so the caller can refuse to guess", () => {
    const rows = [
      row({ id: "far", occurredAt: new Date(AT.getTime() + DAY_MS) }),
      row({ id: "near", occurredAt: new Date(AT.getTime() + 1000) }),
    ];
    expect(findMatches(plan, rows).map((r) => r.id)).toEqual(["near", "far"]);
  });

  it("matches a card bill line only to rows of the same kind and card", () => {
    const bill: PaymentPlan = {
      ...plan,
      type: "bill_settlement",
      targetAccountIds: ["card"],
    };
    expect(findMatches(bill, [row()])).toHaveLength(1);
    expect(
      findMatches(bill, [
        row({ type: "bill_settlement", settledAccountId: "card" }),
      ]),
    ).toHaveLength(1);
    expect(
      findMatches(bill, [
        row({ type: "bill_settlement", settledAccountId: "other-card" }),
      ]),
    ).toEqual([]);
    expect(
      findMatches(bill, [row({ type: "transfer", settledAccountId: "card" })]),
    ).toEqual([]);
  });
});

describe("suggestions", () => {
  const near = (amount: number) => row({ amount });

  it("offers a payment that differs by up to ₹500 or 2%, whichever is smaller", () => {
    // 2% of ₹40,561.46 is ₹811, so the ₹500 cap rules: ₹172.33 over fits.
    const card: PaymentPlan = { ...plan, amount: 4056146 };
    expect(findSuggestions(card, [near(4073379)]).map((r) => r.kind)).toEqual([
      "near",
    ]);
    expect(findSuggestions(card, [near(4056146 + 50_000)])).toHaveLength(1);
    expect(findSuggestions(card, [near(4056146 + 50_001)])).toEqual([]);
    // 2% of ₹1,000 is ₹20, which is the smaller.
    const small: PaymentPlan = { ...plan, amount: 100_000 };
    expect(findSuggestions(small, [near(102_000)])).toHaveLength(1);
    expect(findSuggestions(small, [near(102_001)])).toEqual([]);
  });

  it("never links a near payment on a tick", () => {
    expect(findMatches(plan, [near(2360000 + 20000)])).toEqual([]);
    expect(suggestTolerance(2360000)).toBe(47200);
  });

  it("lists exact ones before near ones", () => {
    const rows = [
      row({ id: "near", amount: 2360000 + 20000 }),
      row({ id: "exact", amount: 2360000 }),
    ];
    expect(findSuggestions(plan, rows).map((r) => r.id)).toEqual([
      "exact",
      "near",
    ]);
  });
});

describe("a card pool", () => {
  const bill: PaymentPlan = {
    ...plan,
    type: "bill_settlement",
    targetAccountIds: ["mastercard", "rupay"],
  };

  it("matches a bill payment to either card on the statement", () => {
    for (const card of ["mastercard", "rupay"]) {
      expect(
        findMatches(bill, [
          row({ type: "bill_settlement", settledAccountId: card }),
        ]),
      ).toHaveLength(1);
    }
    expect(
      findMatches(bill, [
        row({ type: "bill_settlement", settledAccountId: "other" }),
      ]),
    ).toEqual([]);
  });

  it("pairs the partner card's credit with a payment to the other card", () => {
    const credit: CardCredit = {
      id: "c1",
      accountId: "rupay",
      direction: "credit",
      type: "transaction",
      amount: 2360000,
      currency: "INR",
      occurredAt: AT,
      status: "needs_review",
      fromMail: true,
      linked: false,
      words: "CRED bill payment",
    };
    const payment = {
      cardIds: ["mastercard", "rupay"],
      amount: 2360000,
      at: AT,
    };
    expect(cardSideOf(payment, [credit], isCardPaymentCredit)?.id).toBe("c1");
    expect(
      cardSideOf(
        { ...payment, cardIds: ["mastercard"] },
        [credit],
        isCardPaymentCredit,
      ),
    ).toBeNull();
  });
});

describe("findTicksFor", () => {
  const tick = {
    itemId: "i1",
    transactionId: "t1",
    accountId: "bank",
    direction: "debit" as const,
    amount: 2360000,
    currency: "INR",
    occurredAt: AT,
  };
  const alert = {
    accountId: "bank",
    direction: "debit" as const,
    amount: 2360000,
    currency: "INR",
    occurredAt: new Date(AT.getTime() - 3 * 60_000),
  };

  it("finds the tick an alert is for", () => {
    expect(findTicksFor(alert, [tick])).toEqual([tick]);
  });

  it("ignores another account, amount, day or direction", () => {
    expect(findTicksFor({ ...alert, accountId: "x" }, [tick])).toEqual([]);
    expect(findTicksFor({ ...alert, amount: 1 }, [tick])).toEqual([]);
    expect(
      findTicksFor(
        { ...alert, occurredAt: new Date(AT.getTime() + 4 * DAY_MS) },
        [tick],
      ),
    ).toEqual([]);
    expect(findTicksFor({ ...alert, direction: "credit" }, [tick])).toEqual([]);
  });
});

describe("cardSideOf", () => {
  const payment = { cardIds: ["card"], amount: 4073379, at: AT };
  const credit = (extra: Partial<CardCredit> = {}): CardCredit => ({
    id: "c1",
    accountId: "card",
    direction: "credit",
    type: "transaction",
    amount: 4073379,
    currency: "INR",
    occurredAt: new Date(AT.getTime() + 120_000),
    status: "needs_review",
    fromMail: true,
    linked: false,
    words: "CRED bill payment to ICICI card",
    ...extra,
  });

  it("pairs the card's credit from CRED with the bank payment", () => {
    expect(cardSideOf(payment, [credit()], isCardPaymentCredit)?.id).toBe("c1");
  });

  it("pairs a 'payment received' credit with no payee named", () => {
    const received = credit({ words: "Payment received. Thank you" });
    expect(cardSideOf(payment, [received], isCardPaymentCredit)).not.toBeNull();
  });

  it("leaves a refund, another card, amount, window or a typed-in credit", () => {
    const refund = credit({ words: "Refund from Amazon" });
    expect(cardSideOf(payment, [refund], isCardPaymentCredit)).toBeNull();
    for (const other of [
      credit({ accountId: "other" }),
      credit({ amount: 1 }),
      credit({ occurredAt: new Date(AT.getTime() + 4 * DAY_MS) }),
      credit({ fromMail: false }),
      credit({ linked: true }),
      credit({ status: "ignored" }),
      credit({ direction: "debit" }),
    ]) {
      expect(cardSideOf(payment, [other], isCardPaymentCredit)).toBeNull();
    }
  });
});

describe("linkState", () => {
  const at = new Date();
  it("names where a line stands against the real payment", () => {
    expect(
      linkState({ transactionId: null, matchedAt: null, doneAt: null }),
    ).toBe("pending");
    expect(linkState({ transactionId: "t", matchedAt: at, doneAt: null })).toBe(
      "matched",
    );
    expect(
      linkState({ transactionId: "t", matchedAt: null, doneAt: null }),
    ).toBe("waiting_for_alert");
    expect(
      linkState({ transactionId: null, matchedAt: null, doneAt: at }),
    ).toBe("done_without_payment");
  });
});
