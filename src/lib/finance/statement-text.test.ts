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
/** A statement without a table heading is refused, so most layouts need one. */
const HEAD = "Date   Particulars   Amount";
/** The table of rows under a plain heading, without that heading. */
const under = (lines: PdfLine[]) =>
  statementTable([row(HEAD), ...lines], owner).slice(1);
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
    const table = under([row("02/12/26 TO   asha \t SAMPLE   250.00")]);
    expect(table.join("\n")).not.toMatch(/asha|sample/i);
    expect(table[0]).toContain("250.00");
  });

  it("keeps a name part that is inside another word", () => {
    const table = under([row("02/12/26 SAMPLES SHOP 250.00")]);
    expect(table[0]).toContain("SAMPLES");
  });

  it("keeps a UPI ID and hides an email", () => {
    const table = under([
      row("02/12/26 PAY store@okbank 250.00"),
      row("03/12/26 PAY x@example.net 100.00"),
    ]);
    expect(table[0]).toContain("store@okbank");
    expect(table[1]).not.toContain("x@example.net");
    expect(table[1]).toContain("[hidden]");
  });

  it("keeps a 12-digit reference and an amount that a mobile number could match", () => {
    const table = under([
      row("02/12/26 TRF 612345678901 6123456789.00 250.00"),
    ]);
    expect(table[0]).toContain("612345678901");
    expect(table[0]).toContain("6123456789.00");
  });

  it("hides an account number repeated in a narration, in any written form", () => {
    const table = statementTable(
      [
        row("Account No: 50100012341234"),
        row(HEAD),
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
    // A period fact is sent from every page that prints it.
    expect(table.filter((l) => /Statement period/.test(l))).toHaveLength(2);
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
    under([row(`02/12/26 ${"1 ".repeat(50_000)} 250.00`)]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

/** A line with each text starting at its column, as readPdf lays them out. */
function at(...pieces: [number, string][]): string {
  let text = "";
  for (const [column, piece] of pieces) text = text.padEnd(column) + piece;
  return text;
}
const sentFrom = (...texts: string[]) =>
  under(texts.map((t) => row(t))).join("\n");
const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

const ROW = "02/12/26   SHOP   250.00";

describe("review findings", () => {
  it("1: a dated header line with an amount does not start the table", () => {
    const text = [
      row("Statement Date 05/12/2026   Credit Limit 1,00,000.00"),
      row("12 Sample Street, Chennai 600001"),
      row("Joint Holder: RAVI KUMAR"),
      row("Account No: 50100012341234"),
      row(HEAD),
      row(ROW),
    ];
    expect(statementTable(text, owner)).toEqual([HEAD, ROW]);
    expect(findStatementAccount(text, [{ id: "a", last4: "1234" }])).toBe("a");
  });

  it("2: drops page-2 header lines however they are spaced", () => {
    const table = statementTable(
      [
        row("12, Gandhi Road,  Bengaluru - 560038"),
        row("Joint holder : Ravi Kumar"),
        row(HEAD),
        row(ROW),
        row("12, Gandhi Road, Bengaluru-560038", 2),
        row("Joint holder: Ravi Kumar", 2),
        row("Page 2 of 2   A/c XX1234", 2),
        row("03/12/26   SHOP   100.00", 2),
      ],
      owner,
    );
    expect(table).toEqual([HEAD, ROW, "03/12/26   SHOP   100.00"]);
  });

  it("3: sends only the fact from a balance or heading line", () => {
    const sent = sentFrom(
      "12 Sample Street, Chennai 600001          Total amount due   2,000.00",
      "Relationship value total for MRS A SAMPLE, 9 MG Road 560001",
      "9 MG Road      Date     Narration     Amount     Ravi Kumar",
      ROW,
    );
    expect(sent).not.toMatch(/street|chennai|600001|mrs|mg road|560001|ravi/i);
    expect(sent).toMatch(/Total amount due {3}2,000\.00/);
    expect(sent).toMatch(/Date {5}Narration {5}Amount/);
  });

  it.each([
    "Previous dues   2,000.00",
    "Previous Due   2,000.00",
    "Balance B/F   10,000.00",
    "B/F   10,000.00",
    "Brought Forward   10,000.00",
    "Opening Bal.   10,000.00",
    "9,750.00 C/F",
    "Payment Due 500",
    "Last Statement Balance   Rs. 2,000.00",
    "Minimum Amount Due   100.00",
  ])("4: keeps %s", (line) => {
    expect(sentFrom(line, ROW, line)).toBe([line, ROW, line].join("\n"));
  });

  it("4: keeps the card's previous dues", async () => {
    const table = statementTable(await lines("card-aes128"), owner);
    expect(find(table, "Previous dues")).toContain("2,000.00");
  });

  it.each([
    "02/12/26   SHOP   Rs.250.00",
    "02/12/26   SHOP   INR 250.00",
    "02/12/26   SHOP   ₹250.00",
    "1/12/26   SHOP   250.00",
    "Dec 13, 2026   SHOP   250.00",
    "13 Dec 2026   SHOP   250.00",
    "7   02/12/26   SHOP   250.00",
    "02/12/26   SHOP   500",
    "02/12/26   SHOP   1,500 Cr",
  ])("5: takes %s as a row", (line) => {
    expect(sentFrom(line)).toBe(line);
  });

  it.each(["98765 43210", "+91-98765-43210", "080-12345678"])(
    "6: hides the phone %s",
    (phone) => {
      const sent = sentFrom(`02/12/26   CALL ${phone}   250.00`);
      expect(sent).toContain("[hidden]");
      expect(squash(sent)).not.toContain(squash(phone).slice(-8));
    },
  );

  it.each(["A/c No. XX1234", "XX1234", "**1234", "A/C *5678"])(
    "7: hides the short masked number in %s",
    (number) => {
      const sent = sentFrom(`02/12/26   TRF ${number}   250.00`);
      expect(sent).not.toMatch(/1234|5678/);
      expect(sent).toContain("250.00");
    },
  );

  it.each([
    "ashasample@okhdfc",
    "ASHASAMPLE",
    "asha.sample",
    "SAMPLE ASHA",
    "SAMPLEASHA",
  ])("8: hides the name written %s", (name) => {
    const sent = sentFrom(`02/12/26   UPI-${name}   250.00`);
    expect(squash(sent)).not.toMatch(/asha|sample/);
  });

  it.each([
    "CRN 884412345",
    "UCIC: 884412345",
    "Customer Relationship No 884412345",
    "GSTIN 884412345",
    "Call us at 1800-208-2345",
    "PIN 560038 2345",
    "Reward points A/c 884412345",
    "Ref 884412345",
  ])("9: does not take %s for the account", (line) => {
    const text = [row("A/c no XX1234"), row(line)];
    const b = { id: "b", last4: "2345" };
    expect(findStatementAccount(text, [b])).toBeNull();
    expect(findStatementAccount(text, [b, { id: "a", last4: "1234" }])).toBe(
      "a",
    );
  });

  it("9: takes a labelled 10-digit account starting 9", () => {
    expect(
      findStatementAccount(
        [row("Account No: 9876543210")],
        [{ id: "a", last4: "3210" }],
      ),
    ).toBe("a");
  });

  it("10: keeps an amount one space after a number", () => {
    const sent = sentFrom("02/12/26 TRF account 9876 5432 1098 7654 1.00");
    expect(sent).toContain("1.00");
    expect(sent).not.toMatch(/9876|7654/);
  });

  it.each(["ASHA SAMPL", "ASHA SAM", "SAMPL"])(
    "11: hides the truncated name %s",
    (name) => {
      const sent = sentFrom(`02/12/26   TO ${name}   250.00`);
      expect(sent).not.toMatch(/asha|sam/i);
    },
  );

  it("keeps a whole amount after the word card", () => {
    const line = "02/12/26   PAID TO CARD   1500";
    expect(sentFrom(line)).toBe(line);
  });

  it("drops undated lines left of the date column and after four", () => {
    const table = under([
      row(at([4, "02/12/26"], [16, "SHOP"], [40, "250.00"])),
      row("12 Sample Street"),
      row(at([4, "03/12/26"], [16, "SHOP"], [40, "100.00"])),
      ...["one", "two", "three", "four", "five"].map((t) => row(at([16, t]))),
    ]);
    expect(table.map((l) => l.trim().split(/\s+/)[0])).toEqual([
      "02/12/26",
      "03/12/26",
      "one",
      "two",
      "three",
      "four",
    ]);
  });
});

describe("review round 2", () => {
  const heading = at([0, "Date"], [12, "Description"], [40, "Amount"]);
  const shop = at([0, "04/12/2026"], [12, "SHOP"], [40, "250.00"]);
  const account = [{ id: "a", last4: "1234" }];

  it.each([
    [
      at([0, "Statement Date"], [18, "Total Due"], [32, "Minimum Due"]),
      at([0, "15/12/2026"], [18, "2,000.00"], [32, "100.00"]),
    ],
    [at([0, "05/12/2026"], [13, "Statement"], [24, "1,00,000.00"])],
  ])("1: a dated box above the headings is not a row (%#)", (...box) => {
    const text = [
      ...box,
      at([6, "MEENA KUMARI"]),
      at([6, "12 MG Road"]),
      "Card No: XXXX 1234",
      heading,
      shop,
    ].map((t) => row(t));
    const sent = statementTable(text, owner);
    expect(sent.join("\n")).not.toMatch(/meena|mg road|1234|15\/12|05\/12/i);
    expect(sent.slice(-2)).toEqual([heading, shop]);
    expect(findStatementAccount(text, account)).toBe("a");
  });

  it("1: takes rows of a page without headings only in the same columns", () => {
    const next = at([0, "05/12/2026"], [12, "FUEL"], [40, "100.00"]);
    const sent = statementTable(
      [
        row(heading),
        row(shop),
        row(at([8, "06/12/2026"], [20, "MEENA KUMARI"], [40, "100.00"]), 2),
        row(at([0, "07/12/2026"], [12, "12 MG Road"], [60, "100.00"]), 2),
        row(next, 2),
      ],
      owner,
    );
    expect(sent).toEqual([heading, shop, next]);
  });

  const wrapped = (...after: string[]) => {
    const first = at(
      [0, "02/12/26"],
      [12, "UPI-STORE"],
      [40, "612345678901"],
      [60, "250.00"],
    );
    const sent = statementTable(
      ["12 Lotus Towers, Baner", heading, first, ...after].map((t) => row(t)),
      owner,
    );
    return sent.slice(2);
  };

  it.each([
    at([12, "to the store"]),
    at([14, "to the store"]),
    at([40, "REF"]),
  ])("2: keeps the wrapped line %j", (line) => {
    expect(wrapped(line)).toEqual([line]);
  });

  it.each([
    at([20, "MEENA KUMARI"]),
    at([50, "MEENA KUMARI"]),
    at([12, "12, Lotus Towers - Baner"]),
    at([12, "Pune 411045"]),
    at([12, "Nominee: MEENA"]),
    at([12, "Joint Holder RAVI"]),
    at([12, "Address: MG Road"]),
    at([12, "S/O RAVI KUMAR"]),
    at([12, "C/O MEENA"]),
  ])("2: drops %j and everything wrapped after it", (line) => {
    expect(wrapped(line, at([12, "more"]))).toEqual([]);
  });

  it("2: stops wrapping at a gap or a total", () => {
    expect(wrapped("left of it", at([12, "more"]))).toEqual([]);
    expect(wrapped(at([12, "Total Due"]), at([12, "more"]))).toEqual([
      at([12, "Total Due"]),
    ]);
    expect(wrapped(at([12, "Total for MEENA"]))).toEqual([at([12, "Total"])]);
  });

  it.each([
    "Total Outstanding   2,000.00",
    "Outstanding Balance   2,000.00",
    "Total Debit   250.00",
    "Total Debits   250.00",
    "Total Credits : 5,000.00",
    "Total Withdrawals   250.00",
    "Total Deposits   5,000.00",
    "Balance as on 31/12/26   9,750.00",
    "Payment Due Date 05/01/2027",
  ])("3: keeps %s whole", (line) => {
    expect(sentFrom(line, ROW)).toBe([line, ROW].join("\n"));
  });

  it("3: keeps the figure in place after a unit is cut", () => {
    const line = at([0, "Closing Balance (in Rs.)"], [40, "9,750.00"]);
    expect(sentFrom(ROW, line)).toBe(
      [ROW, at([0, "Closing Balance"], [40, "9,750.00"])].join("\n"),
    );
  });

  it("5: nothing before the first table heading is a row, across pages", () => {
    const first = at([0, "04/12/2026"], [12, "SHOP"], [40, "250.00"]);
    const text = [
      ...[
        at([0, "Statement Date"], [18, "Total Due"], [32, "Minimum Due"]),
        at([0, "15/12/2026"], [18, "2,000.00"], [32, "100.00"]),
        at([6, "MEENA KUMARI"]),
        at([6, "12 MG Road"]),
        "Card No: XXXX 1234",
      ].map((t) => row(t)),
      row(heading, 2),
      row(first, 2),
      row(at([12, "MEENA KUMARI"]), 2),
    ];
    expect(statementTable(text, owner)).toEqual([
      "Total Due 2,000.00   Minimum Due 100.00",
      heading,
      first,
    ]);
    expect(findStatementAccount(text, account)).toBe("a");
  });

  it("6: drops a wrapped line ending in a spaced PIN", () => {
    expect(wrapped(at([12, "Pune 411 045"]), at([12, "more"]))).toEqual([]);
  });

  it("7: keeps narration that only contains the owner's name", () => {
    const sent = statementTable(
      [
        "Asha Sample",
        heading,
        shop,
        at([12, "payment to Asha Sample rent"]),
      ].map((t) => row(t)),
      owner,
    );
    expect(sent).toEqual([
      heading,
      shop,
      at([12, "payment to [hidden]    rent"]),
    ]);
  });

  it.each(["(080) 12345678", "+91 80 1234 5678", "9876 543 210"])(
    "4: hides the phone %s",
    (phone) => {
      const sent = sentFrom(`02/12/26   CALL ${phone}   250.00`);
      expect(sent).toContain("[hidden]");
      expect(squash(sent)).not.toContain(squash(phone).slice(-7));
    },
  );
});

describe("review round 3", () => {
  const debits = at(
    [0, "Date"],
    [12, "Particulars"],
    [40, "Debits"],
    [52, "Credits"],
  );
  const amounts = at([0, "Date"], [12, "Description"], [40, "Amount"]);
  const paid = at([0, "02/12/26"], [12, "UPI-STORE"], [40, "250.00"]);
  const came = at([0, "03/12/26"], [12, "NEFT-SALARY"], [52, "500.00"]);
  const fee = at([0, "09/12/26"], [12, "EMI FEE"], [40, "99.00"]);
  const send = (...pages: string[][]) =>
    statementTable(
      pages.flatMap((page, i) => page.map((text) => row(text, i + 1))),
      owner,
    );

  it.each([
    debits,
    at([0, "Date"], [12, "Particulars"], [40, "Dr"], [52, "Cr"]),
  ])("1: keeps page 1 under %s before a later plain heading", (heading) => {
    expect(send([heading, paid, came], [amounts, fee])).toEqual([
      heading,
      paid,
      came,
      amounts,
      fee,
    ]);
  });

  const txn = at(
    [0, "Txn"],
    [12, "Description"],
    [38, "Debit"],
    [52, "Credit"],
    [66, "Balance"],
  );
  it.each([
    [txn, "Date"],
    [
      at([0, "Txn"], [6, "Value"], [16, "Description"], [66, "Balance"]),
      at([0, "Date"], [6, "Date"], [38, "Debit"], [52, "Credit"]),
    ],
    [txn, at([0, "Date"], [6, "Date"])],
    [
      at(
        [0, "Date"],
        [12, "Narration"],
        [38, "Withdrawal"],
        [52, "Deposit"],
        [66, "Closing"],
      ),
      at([38, "Amt."], [52, "Amt."], [66, "Balance"]),
    ],
    [
      at([66, "Closing"]),
      at([0, "Date"], [12, "Narration"], [66, "Balance"]),
      at([38, "Amt."], [52, "Amt."]),
    ],
  ])("1, 4: reads %j as one heading", (...heading) => {
    const one = at([0, "02/12/26"], [12, "SHOP"], [38, "250.00"]);
    expect(send([...heading, one], [amounts, fee])).toEqual([
      ...heading,
      one,
      amounts,
      fee,
    ]);
  });

  it("2: keeps rows above a later heading on the same page", () => {
    expect(send([debits, paid], [came, debits, paid])).toEqual([
      debits,
      paid,
      came,
      debits,
      paid,
    ]);
  });

  it.each([
    ["Date", "Particulars", "Debits", "Credits", "Balance"],
    ["Date", "Particulars", "Purchases", "Payments"],
    ["Date", "Particulars", "Charges", "Payments", "Amount (₹)"],
    ["Date", "Merchant", "Category", "Amount"],
    ["Date", "Narration", "Withdrawals", "Deposits"],
    ["Date", "Narration", "Withdrawal Amt.", "Deposit Amt."],
    ["Txn Date", "Value Date", "Particulars", "Debit", "Credit"],
    ["Dt", "Particulars", "Dr", "Cr"],
    ["Dt.", "Remarks", "Amt."],
  ])("3: keeps the heading %s %s %s", (...words) => {
    const heading = at(...words.map((w, i): [number, string] => [i * 16, w]));
    const one = at([0, "02/12/26"], [32, "SHOP"], [64, "250.00"]);
    expect(send([heading, one, one])).toEqual([heading, one, one]);
  });

  it.each([
    at([40, "Debits"], [52, "Credits"]),
    at([40, "Purchases"], [52, "Payments"]),
    at([40, "Amt."]),
    at([40, "Dr"], [52, "Cr"]),
  ])("3: keeps the column line %j under a heading", (second) => {
    expect(send([amounts, second, paid])).toEqual([amounts, second, paid]);
  });

  it("5: a summary box does not open a table", () => {
    const box = at(
      [0, "Account Details"],
      [30, "Due Date"],
      [50, "Amount Due"],
    );
    const lines = [
      box,
      at([0, "05/01/2027"], [50, "2,000.00"]),
      at([12, "MEENA KUMARI"]),
      at([12, "12 MG Road"]),
    ];
    const sent = send([...lines, amounts, paid]);
    expect(sent.join("\n")).not.toMatch(/meena|mg road|05\/01/i);
    expect(sent.slice(-2)).toEqual([amounts, paid]);
    expect(send(lines)).toEqual([]);
  });

  it("refuses a statement without any table heading", () => {
    expect(send([paid, came])).toEqual([]);
  });

  it.each([
    ["two rows in the table's columns", [paid, "Ledger", "", "", "", "", paid]],
    ["two rows laid out alike", [fee.replace("09", "1"), came, came]],
    ["one row in the table's columns", [paid]],
    [
      "one row under a heading not understood",
      [at([0, "Date"], [30, "Amount"]), at([4, "02/12/26"], [20, "9.00"])],
    ],
  ])("refuses rather than lose %s above the heading", (_, above) => {
    expect(send(above, [amounts, paid])).toEqual([]);
  });

  it("takes a row in a money column no earlier row used", () => {
    expect(send([debits, paid], [came])).toEqual([debits, paid, came]);
  });

  it("refuses a page whose rows sit in other columns", () => {
    const moved = at([6, "04/12/26"], [18, "SHOP"], [46, "250.00"]);
    expect(send([amounts, paid], [moved, moved])).toEqual([]);
  });

  it("refuses when a later page's only row sits in other columns", () => {
    const moved = at([6, "04/12/26"], [18, "SHOP"], [46, "250.00"]);
    expect(send([amounts, paid], [moved])).toEqual([]);
  });

  it("refuses rows in other columns with wrapped lines between them", () => {
    const moved = at([6, "04/12/26"], [18, "SHOP"], [46, "250.00"]);
    const more = ["a", "b", "c", "d"].map((t) => at([18, t]));
    expect(send([amounts, paid], [paid, moved, ...more, moved])).toEqual([]);
  });

  it("refuses a moved row beside rows that were taken", () => {
    const moved = at([6, "04/12/26"], [18, "SHOP"], [46, "250.00"]);
    expect(send([amounts, paid], [paid, moved])).toEqual([]);
  });

  it.each([
    at([0, "Account Details"], [20, "Date"], [40, "Balance"]),
    at([0, "Account Summary"], [20, "Date"], [40, "Amount"]),
  ])("5: %j does not open a table", (box) => {
    const dated = at([0, "05/01/2027"], [12, "MEENA"], [70, "2,000.00"]);
    const sent = send([box, dated, at([12, "12 MG Road"]), amounts, paid]);
    expect(sent.join("\n")).not.toMatch(/meena|mg road/i);
    expect(sent.slice(-2)).toEqual([amounts, paid]);
  });

  const below = (amountAt: number) =>
    send([
      amounts,
      paid,
      at([0, "Account Details"], [20, "Due Date"], [40, "Amount Due"]),
      at([0, "05/01/2027"], [12, "MEENA KUMARI"], [amountAt, "2,000.00"]),
      at([12, "12 MG Road"]),
    ]);

  it("5: a dated line under a summary box below the table is not a row", () => {
    const sent = below(70);
    expect(sent.join("\n")).not.toMatch(/meena|mg road|05\/01/i);
    expect(sent.slice(0, 2)).toEqual([amounts, paid]);
  });

  it("5: refuses when that line could as well be a row", () => {
    expect(below(40)).toEqual([]);
  });

  it.each(["080-1234 5678", "+91 (80) 1234 5678"])(
    "6: hides the phone %s",
    (phone) => {
      const sent = sentFrom(`02/12/26   CALL ${phone}   250.00`);
      expect(sent).toContain("[hidden]");
      expect(sent).not.toMatch(/5678/);
    },
  );
});

describe("whole statements", () => {
  const person = {
    name: "Asha Sample",
    emails: ["asha.sample@example.com"],
  };
  const run = (pages: string[][]) =>
    statementTable(
      pages.flatMap((page, i) => page.map((text) => row(text, i + 1))),
      person,
    );
  const expectNone = (sent: string[], personal: string[]) => {
    const all = squash(sent.join(" "));
    for (const detail of personal) expect(all).not.toContain(squash(detail));
  };

  it("sends a savings statement's table and balances only", () => {
    const heading = at(
      [0, "Date"],
      [12, "Narration"],
      [50, "Ref No"],
      [68, "Withdrawal"],
      [84, "Deposit"],
      [98, "Balance"],
    );
    const top = [
      at([40, "SAMPLE BANK"]),
      at([0, "MS ASHA SAMPLE"], [60, "Branch: MG Road, Pune 411001"]),
      at([0, "Flat 4, Lotus Towers"], [60, "IFSC SMPL0001234"]),
      at([0, "Baner Road, Pune 411045"], [60, "Cust ID 884412345"]),
      at([0, "Joint Holder: RAVI KUMAR"]),
      at([0, "Account No: 50100012341234"], [60, "PAN ABCDE1234F"]),
      at([0, "Statement period 01/12/2026 to 31/12/2026"]),
    ];
    const sent = run([
      [
        ...top,
        heading,
        at([12, "Opening Balance"], [96, "10,000.00"]),
        at(
          [0, "02/12/2026"],
          [12, "UPI-STORE-ashasample@okbank"],
          [50, "612345678901"],
          [70, "250.00"],
          [97, "9,750.00"],
        ),
        at([12, "from A/c XX1234 +91 98765 43210"]),
        at(
          [0, "05/12/2026"],
          [12, "NEFT SAMPLE EMPLOYER"],
          [50, "N339260012345"],
          [84, "5,000.00"],
          [96, "14,750.00"],
        ),
        at([12, "Baner Road, Pune 411045"]),
        at([0, "Flat 4, Lotus Towers"], [60, "Page 1 of 2"]),
      ],
      [
        ...top,
        heading,
        at(
          [0, "09/12/2026"],
          [12, "ATM WDL PUNE"],
          [70, "750.00"],
          [96, "14,000.00"],
        ),
        at([12, "Closing Balance (in Rs.)"], [96, "14,000.00"]),
        at([12, "This is a computer generated statement"]),
        at([0, "Registered office: 9 MG Road, Mumbai 400001"]),
      ],
    ]);
    const period = at([0, "Statement period 01/12/2026 to 31/12/2026"]);
    expect(sent).toEqual([
      period,
      heading,
      at([12, "Opening Balance"], [96, "10,000.00"]),
      at(
        [0, "02/12/2026"],
        [12, "UPI-STORE-[hidden]@okbank"],
        [50, "612345678901"],
        [70, "250.00"],
        [97, "9,750.00"],
      ),
      at([12, "from A/c [hidden] [hidden]"]),
      at(
        [0, "05/12/2026"],
        [12, "NEFT [hidden] EMPLOYER"],
        [50, "N339260012345"],
        [84, "5,000.00"],
        [96, "14,750.00"],
      ),
      period,
      heading,
      at(
        [0, "09/12/2026"],
        [12, "ATM WDL PUNE"],
        [70, "750.00"],
        [96, "14,000.00"],
      ),
      at([12, "Closing Balance"], [96, "14,000.00"]),
    ]);
    expectNone(sent, [
      "asha",
      "sample employer",
      "ravi kumar",
      "Lotus Towers",
      "Baner",
      "411045",
      "50100012341234",
      "884412345",
      "ABCDE1234F",
      "98765 43210",
      "MG Road",
    ]);
  });

  it("sends a card statement's table and summary box only", () => {
    const heading = at(
      [0, "Date"],
      [12, "Transaction Details"],
      [80, "Amount (Rs.)"],
    );
    const sent = run([
      [
        at([0, "SAMPLE BANK CREDIT CARD STATEMENT"]),
        at([0, "Asha Sample"], [60, "Statement Date"], [82, "15/12/2026"]),
        at(
          [0, "Flat 4, Lotus Towers"],
          [60, "Previous Balance"],
          [82, "2,000.00"],
        ),
        at([0, "Baner Road"], [60, "Total Amount Due"], [82, "2,000.00"]),
        at([0, "Pune 411045"], [60, "Minimum Amount Due"], [84, "100.00"]),
        at(
          [0, "Mobile: 9876543210"],
          [60, "Payment Due Date"],
          [82, "05/01/2027"],
        ),
        at(
          [0, "Card No: 4321 XXXX XXXX 4321"],
          [60, "Credit Limit"],
          [80, "1,00,000.00"],
        ),
        heading,
        at([0, "03/12/2026"], [12, "PAYMENT RECEIVED"], [80, "2,000.00 Cr"]),
        at([0, "04/12/2026"], [12, "SAMPLE MART PUNE"], [82, "1,200.50"]),
        at([0, "09/12/2026"], [12, "FUEL card **4321"], [84, "799.50"]),
        at([30, "MEENA KUMARI, 12 MG Road"]),
        at([60, "Total Outstanding"], [82, "2,000.00"]),
        at([0, "asha.sample@example.com"], [60, "Reward points 1200"]),
      ],
      [
        at([0, "Asha Sample"], [60, "Card No: XXXX 4321"]),
        at([0, "Call us at 1800-208-1234"]),
      ],
    ]);
    expect(sent).toEqual([
      at([60, "Previous Balance"], [82, "2,000.00"]),
      at([60, "Total Amount Due"], [82, "2,000.00"]),
      at([60, "Minimum Amount Due"], [84, "100.00"]),
      at([60, "Payment Due Date"], [82, "05/01/2027"]),
      heading,
      at([0, "03/12/2026"], [12, "PAYMENT RECEIVED"], [80, "2,000.00 Cr"]),
      at([0, "04/12/2026"], [12, "[hidden] MART PUNE"], [82, "1,200.50"]),
      at([0, "09/12/2026"], [12, "FUEL card [hidden]"], [84, "799.50"]),
      at([60, "Total Outstanding"], [82, "2,000.00"]),
    ]);
    expectNone(sent, [
      "asha",
      "Lotus",
      "Baner",
      "411045",
      "9876543210",
      "4321",
      "1800",
    ]);
  });
});

describe("a card statement with a summary box and a payment slip", () => {
  it("sends the table and its totals only", () => {
    const person = { name: "Asha Sample", emails: ["asha@example.com"] };
    const heading = at(
      [0, "Date"],
      [12, "Transaction Description"],
      [50, "Ref No"],
      [80, "Amount"],
    );
    const text = [
      [
        at([0, "SAMPLE BANK CREDIT CARD"]),
        at([0, "Statement Date"], [40, "Total Due"], [70, "Minimum Due"]),
        at([0, "15/12/2026"], [40, "2,000.00"], [70, "100.00"]),
        at([6, "MEENA KUMARI"]),
        at([6, "12 MG Road"]),
        at([6, "Indiranagar, Bengaluru 560038"]),
        at([0, "Card No: XXXX 4321"], [40, "Payment Due Date 05/01/2027"]),
        heading,
        at([12, "Previous Balance"], [80, "1,000.00"]),
        at(
          [0, "03/12/2026"],
          [12, "PAYMENT RECEIVED"],
          [50, "N339260012345"],
          [78, "1,000.00 Cr"],
        ),
        at(
          [0, "04/12/2026"],
          [12, "AMAZON PAY INDIA"],
          [50, "612345678901"],
          [80, "1,200.50"],
        ),
        at([12, "BANGALORE IN"]),
        at([50, "ORDER 4417"]),
        at([12, "MEENA KUMARI"]),
        at([12, "12 MG Road"]),
      ],
      [
        at([0, "Asha Sample"], [60, "Card No: XXXX 4321"]),
        at([0, "09/12/2026"], [12, "FUEL STATION"], [82, "799.50"]),
        at([12, "Total Debits"], [80, "2,000.00"]),
        at([20, "PAYMENT SLIP"]),
        at([20, "Asha Sample"], [60, "Card No 5522 1111 2222 4321"]),
        at([20, "12 MG Road, Indiranagar"]),
        at([20, "Cheque No ______"], [60, "Call (080) 12345678"]),
        at([8, "15/12/2026"], [20, "Total Due"], [60, "2,000.00"]),
      ],
    ].flatMap((page, i) => page.map((t) => row(t, i + 1)));

    const sent = statementTable(text, person);
    expect(sent).toEqual([
      "Total Due 2,000.00   Minimum Due 100.00",
      at([40, "Payment Due Date 05/01/2027"]),
      heading,
      at([12, "Previous Balance"], [80, "1,000.00"]),
      at(
        [0, "03/12/2026"],
        [12, "PAYMENT RECEIVED"],
        [50, "N339260012345"],
        [78, "1,000.00 Cr"],
      ),
      at(
        [0, "04/12/2026"],
        [12, "AMAZON PAY INDIA"],
        [50, "612345678901"],
        [80, "1,200.50"],
      ),
      at([12, "BANGALORE IN"]),
      at([50, "ORDER 4417"]),
      at([0, "09/12/2026"], [12, "FUEL STATION"], [82, "799.50"]),
      at([12, "Total Debits"], [80, "2,000.00"]),
      at([20, "Total Due"], [60, "2,000.00"]),
    ]);
    const all = squash(sent.join(" "));
    for (const detail of [
      "asha",
      "meena",
      "MG Road",
      "Indiranagar",
      "560038",
      "4321",
      "080 12345678",
    ])
      expect(all).not.toContain(squash(detail));
    expect(findStatementAccount(text, [{ id: "c", last4: "4321" }])).toBe("c");
  });
});

describe("time limits", () => {
  const timed = (run: () => unknown) => {
    const started = Date.now();
    run();
    expect(Date.now() - started).toBeLessThan(1000);
  };

  it("handles 5,000 header numbers", () => {
    const text = [
      ...Array.from({ length: 5000 }, (_, i) =>
        row(`Account No: ${50100000000000 + i}`),
      ),
      row(HEAD),
      ...Array.from({ length: 200 }, () => row(ROW)),
    ];
    timed(() => statementTable(text, owner));
    timed(() => findStatementAccount(text, [{ id: "a", last4: "1234" }]));
  });

  it.each([
    "1 ",
    "1,11",
    "X ",
    "XXXX",
    "a.",
    "a@",
    "total ",
    "Date  ",
    "12/",
    "asha ",
    "98765 ",
  ])("handles a 100,000-character line of %j", (unit) => {
    const long = unit.repeat(Math.ceil(100_000 / unit.length));
    for (const line of [long, `02/12/26 ${long} 250.00`, `Total ${long}`]) {
      timed(() => under([row(line), row(ROW), row(line)]));
      timed(() => findStatementAccount([row(line)], []));
    }
  });
});

describe("a summary box with its figures under its labels", () => {
  const labels = at(
    [0, "Previous Balance"],
    [22, "Payments"],
    [36, "Purchases"],
    [52, "Total Amount Due"],
  );
  const figures = at(
    [0, "2,000.00"],
    [22, "2,450.00"],
    [36, "2,450.00"],
    [52, "2,000.00 Cr"],
  );
  const paired = "Previous Balance 2,000.00   Total Amount Due 2,000.00 Cr";

  it("sends each balance label with its own figure and nothing else", () => {
    expect(under([row(labels), row(figures), row(ROW)])).toEqual([paired, ROW]);
  });

  it("reads figures set against the right of their columns", () => {
    const right = at([8, "2,000.00"], [63, "1,500.00"]);
    const two = at([0, "Previous Balance"], [52, "Total Amount Due"]);
    expect(under([row(two), row(right), row(ROW)])[0]).toBe(
      "Previous Balance 2,000.00   Total Amount Due 1,500.00",
    );
  });

  it.each([
    ["a figure is missing", at([0, "2,000.00"], [52, "2,000.00"])],
    ["there is one figure too many", `${figures}   100.00`],
    [
      "a figure stands under the next label",
      at([22, "2,000.00"], [30, "1.00"], [36, "2.00"], [52, "3.00"]),
    ],
    [
      "a figure stands left of its label",
      at([0, "1.00"], [10, "2.00"], [36, "3.00"], [52, "4.00"]),
    ],
    [
      "a date stands under a balance",
      at([0, "1.00"], [22, "2.00"], [36, "3.00"], [52, "05/01/27"]),
    ],
    [
      "a name stands under a balance",
      at([0, "MEENA"], [22, "1.00"], [36, "2.00"], [52, "3.00"]),
    ],
    [
      "a card number stands under a balance",
      at([0, "XXXX4321"], [22, "1.00"], [36, "2.00"], [52, "3.00"]),
    ],
  ])("pairs nothing when %s", (_, below) => {
    const sent = under([row(labels), row(below), row(ROW)]).join("\n");
    expect(sent).not.toMatch(/Balance \d|Due \d|meena|4321|05\/01/i);
  });
});

describe("whole-rupee figures beside a number", () => {
  const heading = at(
    [0, "Date"],
    [12, "Particulars"],
    [40, "Debit"],
    [50, "Credit"],
    [60, "Balance"],
  );
  const send = (line: string) =>
    statementTable([row(heading), row(line)], owner).slice(1);

  it.each([
    at([0, "02/12/26"], [12, "BY CLG"], [40, "60000"], [60, "72000"]),
    at([0, "02/12/26"], [12, "NEFT 1234"], [40, "5000"], [60, "7000"]),
    at([0, "02/12/26"], [12, "UPI"], [40, "750"], [50, "500"], [60, "9000"]),
  ])("keeps the columns of %j", (line) => {
    expect(send(line)).toEqual([line]);
  });

  it("still hides a number to the left of the columns", () => {
    const sent = send(
      at([0, "02/12/26"], [12, "987 654 321"], [40, "500"], [60, "9000"]),
    );
    expect(sent[0]).toContain("[hidden]");
    expect(sent[0]).not.toMatch(/987|654/);
    expect(sent[0]).toMatch(/500 +9000$/);
  });

  it("never keeps part of a number before the amount and balance", () => {
    const line = at(
      [0, "02/12/26"],
      [12, "TRF"],
      [20, "4111 1111"],
      [40, "1111"],
      [50, "4321"],
      [60, "500"],
      [70, "9000"],
    );
    expect(send(line).join()).not.toMatch(/4111|4321/);
  });

  it("refuses when a figure can't be told from a number", () => {
    const line = at([0, "02/12/26"], [12, "NEFT 1234   5000   7000"]);
    expect(send(line)).toEqual([]);
  });
});

describe("a summary box as cards print it", () => {
  const send = (...lines: string[]) =>
    under([...lines, ROW].map((t) => row(t))).slice(0, -1);
  const labels = at([0, "Previous Balance"], [30, "Total Amount Due"]);
  const figures = at([0, "2,000.00"], [30, "1,500.00"]);
  const paired = "Previous Balance 2,000.00   Total Amount Due 1,500.00";

  it.each([
    ["Payment Due Date", "05/01/2027"],
    ["Card Number", "XXXXXXXXXXXX4321"],
    ["Card Number", "XXXX XXXX XXXX    4321"],
  ])("sends only the balances beside %s %s", (label, value) => {
    expect(
      send(`${labels.padEnd(60)}${label}`, `${figures.padEnd(60)}${value}`),
    ).toEqual([paired]);
    // Above the table, where a line starting with a date is not yet a row.
    const box = [
      at([0, label], [24, "Previous Balance"]),
      at([0, value], [24, "2,000.00"]),
    ];
    const sent = statementTable(
      [...box, HEAD, ROW].map((t) => row(t)),
      owner,
    );
    expect(sent).toEqual(["Previous Balance 2,000.00", HEAD, ROW]);
  });

  it.each(["Rs.", "INR", "₹"])("reads a figure after %s", (unit) => {
    const below = at(
      [0, unit],
      [6, "2,000.00"],
      [30, unit],
      [36, "1,500.00"],
      [46, "Cr"],
    );
    expect(send(labels, below)).toEqual([`${paired} Cr`]);
  });

  it.each([
    [
      [at([0, "Previous"], [30, "Total Amount"])],
      at([0, "Balance"], [30, "Due"]),
      paired,
    ],
    [
      [at([0, "Previous Balance"], [30, "Total Amount"])],
      at([30, "Due"]),
      paired,
    ],
    [
      [at([0, "Previous Balance"], [30, "Minimum"])],
      at([30, "Amount Due"]),
      "Previous Balance 2,000.00   Minimum Amount Due 1,500.00",
    ],
    [[at([0, "Account Summary"])], labels, paired],
  ])("joins labels %#", (above, below, sent) => {
    expect(send(...above, below, figures).at(-1)).toBe(sent);
  });

  it("never sends the second half of a label as a whole one", () => {
    const sent = send(
      at([44, "Minimum"]),
      at([0, "Previous Balance"], [30, "Amount Due"]),
      figures,
    );
    expect(sent.join("\n")).not.toContain("1,500.00");
  });

  it("drops a total due printed under the word Minimum", () => {
    const sent = send(
      at([0, "Minimum"]),
      at([0, "Amount Due"], [30, "200.00"]),
    );
    expect(sent.join("\n")).not.toContain("200.00");
  });
});

describe("a number wrapped onto the next line", () => {
  const heading = at(
    [0, "Date"],
    [12, "Narration"],
    [44, "Ref No"],
    [66, "Amount"],
  );
  const dated = (narration: string, reference = "") =>
    at([0, "02/12/26"], [12, narration], [44, reference], [66, "250.00"]);
  const next = at([0, "03/12/26"], [12, "SHOP"], [66, "100.00"]);
  const send = (header: string[], ...table: string[]) =>
    statementTable(
      [...header, heading, ...table].map((t) => row(t)),
      owner,
    ).join("\n");
  const card = ["Card No: XXXX XXXX XXXX 4321"];
  const account = ["Account No: 50100234789125"];

  it.each([
    ["groups", card, "TRF TO 4111 1111", ["1111 4321"]],
    ["the header's account", account, "TRF TO 5010023478", ["9125"]],
    ["the header's last four", card, "TRF TO 41111111", ["11114321"]],
    ["a card number", [], "TRF TO 41111111", ["11111111"]],
    ["three lines", [], "TRF TO 4111", ["1111 1111", "1111"]],
    ["a later line", [], "TRF TO", ["CARD 41111111", "11111111"]],
  ])("is hidden in every part: %s", (_, header, first, rest) => {
    const sent = send(
      header,
      dated(first),
      ...rest.map((t) => at([12, t])),
      next,
    );
    expect(sent).not.toMatch(/\d{4}(?![\d/]*\.)(?<!2026)/);
    expect(sent).toContain("250.00");
    expect(sent).toContain("100.00");
  });

  it("is hidden when a reference stands beside the first half", () => {
    const sent = send(
      card,
      dated("TRF TO 4111 1111", "612345678901"),
      at([12, "1111 4321"]),
    );
    expect(sent).not.toMatch(/4111|1111|4321/);
    expect(sent).toContain("612345678901");
  });

  it("is hidden when the second half repeats the header and is dropped", () => {
    const sent = send(
      ["Ref 50100234789125", "Branch code 9125 MG ROAD"],
      dated("TRF TO 5010023478"),
      at([12, "9125 MG ROAD"]),
    );
    expect(sent).not.toMatch(/5010|9125|MG ROAD/);
  });

  it.each([
    ["a wrapped reference", "UPI 61234567", "89012345"],
    ["digits that make nothing", "TRF 4111", "SHOP"],
  ])("keeps %s", (_, first, second) => {
    const sent = send(card, dated(first), at([12, second]));
    expect(sent).toContain(first);
    expect(sent).toContain(second);
  });

  it("never joins the next row's digits", () => {
    const sent = send(
      [],
      dated("TRF 41111111"),
      at([0, "11111111"], [12, "SHOP"]),
      next,
    );
    expect(sent).toContain("41111111");
  });
});

describe("whole-rupee amounts beside a wrapped line", () => {
  const heading = at(
    [0, "Date"],
    [12, "Narration"],
    [40, "Debit"],
    [50, "Credit"],
    [60, "Balance"],
  );

  it("never join the digits wrapped under the narration", () => {
    const line = at([0, "02/12/26"], [12, "SHOP"], [40, "1500"], [60, "9000"]);
    const sent = statementTable(
      [heading, line, at([12, "1111 2222"])].map((t) => row(t)),
      owner,
    );
    expect(sent).toContain(line);
  });
});

describe("the upper line of a summary box", () => {
  const send = (upper: string) =>
    under(
      [
        upper,
        at([0, "Previous Balance"], [30, "Amount Due"]),
        at([0, "2,000.00"], [30, "1,500.00"]),
        ROW,
      ].map((t) => row(t)),
    ).join("\n");

  it.each(["Minimum (5%)", "Minimum*1", "Min. 5%"])(
    "keeps %j with the Amount Due under it",
    (half) => {
      expect(send(at([30, half]))).not.toContain("Amount Due 1,500.00");
    },
  );

  it.each(["Credit Limit 1,00,000.00", "Statement Date 05/12/2026"])(
    "leaves %j apart",
    (line) => {
      expect(send(line)).toContain(
        "Previous Balance 2,000.00   Amount Due 1,500.00",
      );
    },
  );
});

describe("a number broken over every line that is sent", () => {
  const heading = at(
    [0, "Date"],
    [12, "Narration"],
    [44, "Value Dt"],
    [66, "Amount"],
  );
  const dated = (narration: string, valueDate = "") =>
    at([0, "02/12/26"], [12, narration], [44, valueDate], [66, "250.00"]);
  // The header's last four make any long number ending so worth hiding.
  const send = (...table: string[]) =>
    statementTable(
      ["Card No: XXXX XXXX XXXX 4321", heading, ...table].map((t) => row(t)),
      owner,
    ).join("\n");

  it.each([
    [["SHOP", "MART", "4111", "111111114321"]],
    [["SHOP", "4111", "1111 1111", "4321"]],
  ])("is hidden down to the last of them: %j", (rest) => {
    const sent = send(dated("TRF TO"), ...rest.map((t) => at([12, t])));
    expect(sent).not.toMatch(/4111|1111|4321/);
  });

  it.each(["05/12/26", "05/12/2026"])(
    "never alters the value date %s",
    (valueDate) => {
      const sent = send(
        dated("TRF TO 41111111", valueDate),
        at([12, "11114321"]),
      );
      expect(sent).not.toMatch(/41111111|11114321/);
      expect(sent).toContain(valueDate);
      expect(sent).toContain("02/12/26");
    },
  );

  it("is hidden after an amount in the narration", () => {
    const sent = send(dated("FX 12.50 TO 41111111"), at([12, "11114321"]));
    expect(sent).not.toMatch(/41111111|11114321/);
    expect(sent).toContain("12.50");
    expect(sent).toContain("250.00");
  });

  it("is hidden when the narration is only digits", () => {
    const sent = send(dated("4111 1111"), at([12, "1111 4321"]));
    expect(sent).not.toMatch(/4111|4321/);
    expect(sent).toContain("250.00");
  });
});

describe("Amount Due on its own line under a Minimum", () => {
  const send = (upper: string) =>
    under(
      [upper, at([0, "Amount Due"], [30, "200.00"]), ROW].map((t) => row(t)),
    ).join("\n");

  it.each(["Minimum (5%)", "Minimum*1", "Min. 5%", "Minimum"])(
    "is not sent under %j",
    (upper) => {
      expect(send(upper)).not.toContain("200.00");
    },
  );

  it("is sent under a whole Minimum Amount Due line", () => {
    expect(send("Minimum Amount Due 100.00")).toContain("200.00");
  });
});
