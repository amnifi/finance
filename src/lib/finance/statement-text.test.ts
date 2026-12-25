import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type PdfLine, readPdf } from "./statement-pdf";
import { findStatementAccount, statementTable } from "./statement-text";

const load = (name: string) =>
  new Uint8Array(
    readFileSync(
      new URL(`../../../test/fixtures/statements/${name}.pdf`, import.meta.url),
    ),
  );

async function lines(name: string): Promise<PdfLine[]> {
  const read = await readPdf(load(name), "SAMP0101");
  if (!read.ok) throw new Error(read.reason);
  return read.lines;
}

const row = (text: string, page = 1): PdfLine => ({ page, text });
const owner = { name: "Asha Sample", emails: ["asha@example.com"] };
const find = (all: string[], needle: string) => {
  const line = all.find((l) => l.includes(needle));
  if (!line) throw new Error(`No line with ${needle}`);
  return line;
};

describe("findStatementAccount", () => {
  it("finds the bank account from its labelled number", async () => {
    const bank = await lines("bank-aes256");
    expect(
      findStatementAccount(bank, [
        { id: "a", last4: "1234" },
        { id: "b", last4: "9999" },
      ]),
    ).toBe("a");
  });

  it("returns null when two accounts share the last four", async () => {
    const bank = await lines("bank-aes256");
    expect(
      findStatementAccount(bank, [
        { id: "a", last4: "1234" },
        { id: "b", last4: "1234" },
      ]),
    ).toBeNull();
  });

  it("finds a card from its masked number", async () => {
    const card = await lines("card-aes128");
    expect(
      findStatementAccount(card, [
        { id: "card", last4: "4321" },
        { id: "other", last4: "9999" },
      ]),
    ).toBe("card");
  });

  it("prefers a labelled number over an unlabelled one", () => {
    const text = [row("A/c No 50100012341234"), row("XXXX XXXX XXXX 9999")];
    const accounts = [
      { id: "a", last4: "1234" },
      { id: "b", last4: "9999" },
    ];
    expect(findStatementAccount(text, accounts)).toBe("a");
    expect(findStatementAccount([row("XXXX XXXX XXXX 9999")], accounts)).toBe(
      "b",
    );
  });

  it("does not take a phone number ending in the last four", () => {
    const text = [row("Phone 9876543210")];
    expect(findStatementAccount(text, [{ id: "a", last4: "3210" }])).toBeNull();
  });

  it("reads only the header, not the rows", () => {
    const text = [row("02/12/26 UPI-SAMPLE STORE 612345678901 250.00")];
    expect(findStatementAccount(text, [{ id: "a", last4: "8901" }])).toBeNull();
  });

  it("never matches an account without a last four", () => {
    const text = [row("Account No: 50100012341234")];
    expect(findStatementAccount(text, [{ id: "a", last4: null }])).toBeNull();
  });

  it("stays fast on a long line of digits and spaces", () => {
    const text = [row(`Account ${"1 ".repeat(50_000)}`)];
    const started = Date.now();
    findStatementAccount(text, [{ id: "a", last4: "1234" }]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("statementTable", () => {
  it("keeps amounts and the reference, and hides the owner's details", async () => {
    const bank = await lines("bank-aes256");
    const sent = statementTable(bank, owner).join("\n");
    expect(sent).not.toMatch(/asha|sample street|50100012341234|ABCDE1234F/i);
    expect(sent).not.toMatch(/asha@example\.com/i);
    expect(sent).toContain("612345678901");
    expect(sent).toContain("250.00");
    expect(sent).toContain("N339260012345");
    expect(sent).toMatch(/Debit\s+Credit\s+Balance/);
    expect(sent).toMatch(/closing balance/i);
  });

  it("keeps the masked card's amounts and hides the card number", async () => {
    const card = await lines("card-aes128");
    const table = statementTable(card, owner);
    expect(find(table, "PAYMENT RECEIVED")).toContain("2,000.00 Cr");
    expect(find(table, "Total amount due")).toContain("2,000.00");
    expect(table.join("\n")).not.toMatch(/4321/);
  });

  it("masks the owner's name in any case and spacing", () => {
    const table = statementTable(
      [row("02/12/26 TO   asha \t SAMPLE   250.00")],
      owner,
    );
    expect(table.join("\n")).not.toMatch(/asha|sample/i);
    expect(table[0]).toContain("250.00");
  });

  it("keeps a name part that is inside another word", () => {
    const table = statementTable([row("02/12/26 SAMPLES SHOP 250.00")], owner);
    expect(table[0]).toContain("SAMPLES");
  });

  it("keeps a UPI ID and hides an email", () => {
    const table = statementTable(
      [
        row("02/12/26 PAY store@okbank 250.00"),
        row("03/12/26 PAY x@example.net 100.00"),
      ],
      owner,
    );
    expect(table[0]).toContain("store@okbank");
    expect(table[1]).not.toContain("x@example.net");
    expect(table[1]).toContain("[hidden]");
  });

  it("keeps a 12-digit reference and an amount that a mobile number could match", () => {
    const table = statementTable(
      [row("02/12/26 TRF 612345678901 6123456789.00 250.00")],
      owner,
    );
    expect(table[0]).toContain("612345678901");
    expect(table[0]).toContain("6123456789.00");
  });

  it("hides an account number repeated in a narration, in any written form", () => {
    const table = statementTable(
      [
        row("Account No: 50100012341234"),
        row("02/12/26 TRF from 5010-0012-3412-34 250.00"),
        row("03/12/26 AUTOPAY XXXXXX-XXXX1234 100.00"),
      ],
      owner,
    );
    const sent = table.join("\n");
    expect(sent).not.toMatch(/5010|XXXX|1234 100/);
    expect(find(table, "TRF from")).toContain("250.00");
    expect(find(table, "AUTOPAY")).toContain("100.00");
  });

  it("keeps a wrapped narration inside the span", async () => {
    const bank = await lines("bank-aes256");
    const table = statementTable(bank, owner);
    expect(find(table, "payment to")).toContain("okbank");
  });

  it("drops a repeated page header and keeps the headings", async () => {
    const bank = await lines("bank-aes256");
    const table = statementTable(bank, owner);
    expect(table.filter((l) => /Narration/.test(l))).toHaveLength(2);
    expect(table.filter((l) => /SAMPLE BANK/.test(l))).toHaveLength(0);
    expect(table.filter((l) => /Statement period/.test(l))).toHaveLength(1);
  });

  it("keeps each amount in its column after masking", async () => {
    const bank = await lines("bank-aes256");
    const table = statementTable(bank, owner);
    const raw = find(
      bank.map((l) => l.text),
      "UPI-SAMPLE STORE",
    );
    const kept = find(table, "612345678901");
    expect(kept.indexOf("250.00")).toBe(raw.indexOf("250.00"));
    expect(kept.indexOf("9,750.00")).toBe(raw.indexOf("9,750.00"));
    expect(kept.indexOf("612345678901")).toBe(raw.indexOf("612345678901"));
  });

  it("returns nothing when no row has a date and an amount", () => {
    expect(
      statementTable(
        [row("SAMPLE BANK"), row("Closing Balance 14,750.00")],
        owner,
      ),
    ).toEqual([]);
  });

  it("stays fast on a long line of digits and spaces", () => {
    const started = Date.now();
    statementTable([row(`02/12/26 ${"1 ".repeat(50_000)} 250.00`)], owner);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
