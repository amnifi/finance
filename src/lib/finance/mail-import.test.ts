import { describe, expect, it } from "vitest";
import {
  amountsIn,
  htmlToText,
  matchAccount,
  parseWallClock,
  readCurrency,
  readExtraction,
} from "./mail-import";

const email = {
  subject: "Alert: You have done a UPI txn",
  text: "Dear Customer, Rs.1,250.50 has been debited from account **4321 to VPA shop@okaxis on 05-10-26. Your UPI transaction reference number is 527812345678. Avl bal Rs 1,23,456.00",
  receivedAt: new Date("2026-10-05T10:00:00+05:30"),
};

describe("htmlToText", () => {
  it("drops markup, styles and entities", () => {
    expect(
      htmlToText(
        "<style>p{}</style><p>Rs.&nbsp;500 debited</p><div>Ref&#58; 12</div>",
      ),
    ).toBe("Rs. 500 debited\nRef: 12");
  });
});

describe("amountsIn", () => {
  it("reads plain and Indian-grouped figures", () => {
    const found = amountsIn(email.text);
    expect(found.has(125050)).toBe(true);
    expect(found.has(12345600)).toBe(true);
  });
});

describe("parseWallClock", () => {
  it("reads a date and time as IST", () => {
    expect(parseWallClock("2026-10-05T09:30")?.toISOString()).toBe(
      "2026-10-05T04:00:00.000Z",
    );
    expect(parseWallClock("05/10/2026")).toBeNull();
  });
});

describe("readExtraction", () => {
  it("keeps an answer the email backs up", () => {
    const result = readExtraction(
      {
        transaction: true,
        amount: "1250.50",
        direction: "debit",
        date: "2026-10-05T09:30",
        account_last4: "XX4321",
        counterparty: "shop@okaxis",
        reference: "527812345678",
        balance_after: "Rs 123456.00",
        description: "UPI payment to shop",
      },
      email,
    );
    expect(result.ok && result.value).toMatchObject({
      amount: 125050,
      direction: "debit",
      last4: "4321",
      reference: "527812345678",
      balanceAfter: 12345600,
    });
  });

  it("refuses an amount the email does not print", () => {
    const result = readExtraction(
      { transaction: true, amount: "1350.50", direction: "debit" },
      email,
    );
    expect(result).toMatchObject({ ok: false, status: "failed" });
  });

  it("skips what is not a transaction", () => {
    expect(readExtraction({ transaction: false }, email)).toMatchObject({
      ok: false,
      status: "skipped",
    });
  });

  it("falls back to the received time for an implausible date", () => {
    const result = readExtraction(
      {
        transaction: true,
        amount: "1250.50",
        direction: "debit",
        date: "2027-01-01",
      },
      email,
    );
    expect(result.ok && result.value.occurredAt).toEqual(email.receivedAt);
  });
});

describe("matchAccount", () => {
  const accounts = [
    { id: "a1", name: "Savings", last4: "4321", institutionName: "HDFC Bank" },
    { id: "a2", name: "Salary", last4: "4321", institutionName: "ICICI Bank" },
    { id: "a3", name: "Card", last4: null, institutionName: "Axis Bank" },
  ];
  const instruments = [
    { id: "i1", accountId: "a3", identifier: "9876" },
    { id: "i2", accountId: "a1", identifier: "me@okhdfcbank" },
  ];

  it("matches a card through its instrument", () => {
    expect(
      matchAccount({ last4: "9876", upiId: null }, accounts, instruments, ""),
    ).toEqual({ ok: true, accountId: "a3", instrumentId: "i1" });
  });

  it("matches the owner's UPI ID", () => {
    expect(
      matchAccount(
        { last4: null, upiId: "me@okhdfcbank" },
        accounts,
        instruments,
        "",
      ),
    ).toEqual({ ok: true, accountId: "a1", instrumentId: "i2" });
  });

  it("tells same digits apart by the bank in the sender", () => {
    expect(
      matchAccount(
        { last4: "4321", upiId: null },
        accounts,
        instruments,
        "alerts@icicibank.com",
      ),
    ).toEqual({ ok: true, accountId: "a2", instrumentId: null });
    expect(
      matchAccount({ last4: "4321", upiId: null }, accounts, instruments, "x"),
    ).toMatchObject({ ok: false });
  });

  it("explains a missing account", () => {
    const result = matchAccount(
      { last4: "0000", upiId: null },
      accounts,
      instruments,
      "",
    );
    expect(result.ok ? "" : result.reason).toMatch(/ending 0000/);
  });
});

describe("readCurrency", () => {
  it("reads codes and symbols, and defaults to rupees", () => {
    expect(readCurrency("usd")).toBe("USD");
    expect(readCurrency("$")).toBe("USD");
    expect(readCurrency("Rs.")).toBe("INR");
    expect(readCurrency(null)).toBe("INR");
    expect(readCurrency("dollars")).toBe("INR");
  });
});

describe("readExtraction currency", () => {
  it("keeps a foreign amount as printed, with its currency", () => {
    const result = readExtraction(
      {
        transaction: true,
        amount: "USD 12.99",
        currency: "USD",
        direction: "debit",
        account_last4: "1234",
      },
      {
        subject: "Card transaction alert",
        text: "USD 12.99 spent on your credit card XX1234 at NETFLIX.COM",
        receivedAt: new Date("2026-10-05T10:00:00+05:30"),
      },
    );
    expect(result.ok && result.value).toMatchObject({
      amount: 1299,
      currency: "USD",
    });
  });
});

describe("htmlToText with malformed character codes", () => {
  it("drops codes that name no character instead of throwing", () => {
    expect(htmlToText("Rs 500 &#99999999;debited")).toBe("Rs 500 debited");
    expect(htmlToText("a&#55296;b")).toBe("a b");
    // Postgres cannot store NUL in text.
    expect(htmlToText("a&#0;b")).toBe("a b");
  });

  it("still reads the valid ones", () => {
    expect(htmlToText("&#8377;500 &#128179;")).toBe("₹500 💳");
  });
});
