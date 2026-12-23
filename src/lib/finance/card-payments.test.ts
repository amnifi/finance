import { describe, expect, it } from "vitest";
import {
  cardDigitsIn,
  cardPayee,
  classifyAlert,
  isCardPaymentCredit,
  resolveCardPaid,
} from "./card-payments";

describe("cardPayee", () => {
  it.each([
    ["UPI to CRED Club", "CRED"],
    ["cred.club@axisb", "CRED"],
    ["UPI to slice small finance bank", "Slice"],
    ["HDFC Bank credit card payment", "Credit card payment"],
    ["CREDIT CARD BILL PAYMENT", "Credit card payment"],
    ["BillDesk payment to ICICI Bank card", "BillDesk card payment"],
  ])("recognises %s", (text, payee) => {
    expect(cardPayee(text)).toBe(payee);
  });

  it.each([
    "UPI to DINESH BABU",
    "Credit of salary",
    "Swiggy order",
    "BillDesk electricity bill",
    "A slice of pizza",
    "Accredited school fees",
  ])("leaves %s alone", (text) => {
    expect(cardPayee(text)).toBeNull();
  });
});

describe("isCardPaymentCredit", () => {
  it("reads a card's payment received mail, not a refund", () => {
    expect(isCardPaymentCredit("CRED bill payment to ICICI card")).toBe(true);
    expect(isCardPaymentCredit("Payment received towards your card")).toBe(
      true,
    );
    expect(isCardPaymentCredit("Refund from Amazon")).toBe(false);
  });
});

describe("cardDigitsIn", () => {
  it("reads the digits an alert prints", () => {
    expect(cardDigitsIn("paid to card ending 4242 today")).toEqual(["4242"]);
    expect(cardDigitsIn("Card XX1234 and xx9876")).toEqual(["1234", "9876"]);
    expect(cardDigitsIn("ref 670003365480")).toEqual([]);
  });
});

describe("resolveCardPaid", () => {
  const cards = [
    { id: "a", last4: "1111" },
    { id: "b", last4: "2222" },
  ];

  it("takes the card the digits name", () => {
    expect(
      resolveCardPaid({
        amount: 100,
        text: "to card ending 2222",
        cards,
        dues: [],
      }),
    ).toEqual({ ok: true, cardId: "b", by: "digits" });
  });

  it("takes the one bill that still asks that amount", () => {
    const dues = [
      { cardId: "a", remaining: 4073379, billed: 4073379 },
      { cardId: "b", remaining: 108700, billed: 108700 },
    ];
    expect(resolveCardPaid({ amount: 108700, text: "", cards, dues })).toEqual({
      ok: true,
      cardId: "b",
      by: "amount",
    });
  });

  it("falls back to what the statement billed for a part paid bill", () => {
    const dues = [{ cardId: "a", remaining: 100, billed: 5000 }];
    expect(resolveCardPaid({ amount: 5000, text: "", cards, dues })).toEqual({
      ok: true,
      cardId: "a",
      by: "amount",
    });
  });

  it("does not guess between two bills of one amount, or with none", () => {
    const dues = [
      { cardId: "a", remaining: 500, billed: 500 },
      { cardId: "b", remaining: 500, billed: 500 },
    ];
    expect(resolveCardPaid({ amount: 500, text: "", cards, dues }).ok).toBe(
      false,
    );
    expect(resolveCardPaid({ amount: 7, text: "", cards, dues }).ok).toBe(
      false,
    );
  });
});

describe("classifyAlert", () => {
  const base = {
    amount: 108700,
    text: "",
    cards: [{ id: "b", last4: "2222" }],
    dues: [{ cardId: "b", remaining: 108700, billed: 108700 }],
  };

  it("files a bank debit to CRED as a payment of the card owing that amount", () => {
    expect(
      classifyAlert({
        ...base,
        direction: "debit",
        accountType: "savings",
        words: "CRED Club UPI to CRED Club",
      }),
    ).toEqual({ kind: "card-bill", payee: "CRED", cardId: "b" });
  });

  it("leaves the card open when the amount fits no bill", () => {
    expect(
      classifyAlert({
        ...base,
        amount: 5,
        direction: "debit",
        accountType: "savings",
        words: "UPI to CRED Club",
      }),
    ).toEqual({ kind: "card-bill", payee: "CRED", cardId: null });
  });

  it("treats the card's payment credit as the receipt, not income", () => {
    expect(
      classifyAlert({
        ...base,
        direction: "credit",
        accountType: "credit_card",
        words: "CRED bill payment to ICICI card",
      }),
    ).toEqual({ kind: "card-credit" });
  });

  it("is ordinary for everything else", () => {
    expect(
      classifyAlert({
        ...base,
        direction: "debit",
        accountType: "savings",
        words: "UPI to DINESH BABU",
      }),
    ).toEqual({ kind: "ordinary" });
    expect(
      classifyAlert({
        ...base,
        direction: "credit",
        accountType: "savings",
        words: "CRED cashback",
      }),
    ).toEqual({ kind: "ordinary" });
    expect(
      classifyAlert({
        ...base,
        direction: "debit",
        accountType: "credit_card",
        words: "CRED",
      }),
    ).toEqual({ kind: "ordinary" });
  });
});

describe("a card pool", () => {
  // One bill, carried by the Mastercard, covering the RuPay card too.
  const cards = [
    { id: "mastercard", last4: "1111" },
    { id: "rupay", last4: "2222" },
  ];
  const dues = [{ cardId: "mastercard", remaining: 4000_00, billed: 4000_00 }];

  it("recognises a payment equal to the pool's combined bill", () => {
    expect(
      classifyAlert({
        direction: "debit",
        accountType: "savings",
        amount: 4000_00,
        words: "UPI to CRED Club",
        text: "",
        cards,
        dues,
      }),
    ).toEqual({ kind: "card-bill", payee: "CRED", cardId: "mastercard" });
  });

  it("takes the card the digits name, whichever card of the pool", () => {
    expect(
      resolveCardPaid({ amount: 5, text: "card ending 2222", cards, dues }),
    ).toEqual({ ok: true, cardId: "rupay", by: "digits" });
  });

  it("does not resolve a payment that matches neither the pool nor a card", () => {
    expect(resolveCardPaid({ amount: 3000_00, text: "", cards, dues }).ok).toBe(
      false,
    );
  });
});
