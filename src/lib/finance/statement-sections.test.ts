import { describe, expect, it } from "vitest";
import { printedBalances } from "./statement-figures";
import type { PdfLine } from "./statement-pdf";
import { quietStatement, statementSections } from "./statement-sections";
import { statementTable } from "./statement-text";

const SAVINGS = "50100000001234";
const CURRENT = "50200000005678";
const OWNER = { name: "Asha Sample", emails: ["asha@example.com"] };

const pages = (...all: string[][]): PdfLine[] =>
  all.flatMap((page, i) => page.map((text) => ({ page: i + 1, text })));

const cover = [
  "Account Relationship Summary",
  "INR  SAVINGS ACCOUNTS     9,250.00 CR",
  "INR  CURRENT ACCOUNTS         0.00 CR",
];
const head = (number: string, type: string, opening: string) => [
  "ASHA SAMPLE",
  `Account Number  : ${number}`,
  `Account Type  : ${type} - RESIDENT`,
  "Statement From  : 01/11/2026 To 30/11/2026",
  `Opening Balance  : ${opening}    Limit  : 0.00`,
];
const heading =
  "Txn Date    Narration                         Withdrawals      Deposits    Closing Balance";
const row = (
  day: string,
  text: string,
  out: string,
  into: string,
  bal: string,
) =>
  `${day}  ${text.padEnd(32)}${out.padStart(13)}${into.padStart(14)}${bal.padStart(19)}`;
const summary = (...figures: string[]) => [
  "SUMMARY",
  "Opening Balance     Debit Amount     Credit Amount     Closing Balance",
  figures[0].padEnd(20) +
    figures[1].padEnd(17) +
    figures[2].padEnd(18) +
    figures[3],
];

const first = [
  ...head(SAVINGS, "SAVINGS", "10,000.00"),
  heading,
  row("01/11/2026", "UPI-SAMPLE STORE", "500.00", "", "9,500.00"),
];
const second = [
  ...head(SAVINGS, "SAVINGS", "10,000.00"),
  heading,
  row("03/11/2026", `TRANSFER TO ${CURRENT}`, "250.00", "", "9,250.00"),
];
const end = [
  ...head(SAVINGS, "SAVINGS", "10,000.00"),
  ...summary("10,000.00", "750.00", "0.00", "9,250.00"),
];
const empty = [
  ...head(CURRENT, "CURRENT", "0.00"),
  ...summary("0.00", "0.00", "0.00", "0.00"),
];
const combined = pages(cover, first, second, end, empty);

describe("the accounts of one PDF", () => {
  it("gives each account its own pages", () => {
    const sections = statementSections(combined);
    expect(
      sections.map((s) => ({
        label: s.label,
        last4: s.last4,
        pages: [...new Set(s.lines.map((l) => l.page))],
      })),
    ).toEqual([
      { label: "Savings account ··1234", last4: "1234", pages: [2, 3, 4] },
      { label: "Current account ··5678", last4: "5678", pages: [5] },
    ]);
  });

  it("keeps another account's zero balances out of the table", () => {
    const [savings] = statementSections(combined);
    const table = statementTable(savings.lines, OWNER, savings.others);
    expect(table.length).toBeGreaterThan(0);
    const { opening, closing } = printedBalances(table, false, "bank");
    expect([...new Set(opening)]).toEqual([1_000_000]);
    expect([...new Set(closing)]).toEqual([925_000]);
  });

  it("hides the other account's number in a narration", () => {
    const [savings] = statementSections(combined);
    const table = statementTable(savings.lines, OWNER, savings.others);
    expect(table.join("\n")).not.toContain(CURRENT);
    expect(table.join("\n")).not.toContain("5678");
  });

  it("gives a page that names no account to the one before", () => {
    const more = [
      heading,
      row("04/11/2026", "UPI-SAMPLE FUEL", "50.00", "", "9,200.00"),
    ];
    const [savings] = statementSections(pages(first, more, empty));
    expect(new Set(savings.lines.map((l) => l.page))).toEqual(new Set([1, 2]));
  });

  const letter = [
    `Account Number  : ${CURRENT}`,
    "Please update your nominee at a branch.",
  ];
  it.each<[string, PdfLine[]]>([
    ["one account", pages(cover, first, second, end)],
    ["no account number", pages([heading, ...first.slice(6)])],
    ["a letter about another account", pages(first, letter, second, end)],
    ["two accounts on one page", pages(first, [...end, ...empty])],
    ["rows before any account", pages([heading, first[6]], end, empty)],
  ])("reads the PDF whole: %s", (_name, lines) => {
    const sections = statementSections(lines);
    expect(sections).toHaveLength(1);
    expect(sections[0].lines).toEqual(lines);
    expect(sections[0].last4).toBeNull();
  });
});

describe("an account with no transactions", () => {
  it("is a statement with no lines", () => {
    expect(quietStatement(pages(empty))).toEqual({
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      opening: 0,
      closing: 0,
      lines: [],
    });
  });

  it("may hold money", () => {
    const quiet = pages([
      ...head(CURRENT, "CURRENT", "1,500.00"),
      ...summary("1,500.00", "0.00", "0.00", "1,500.00"),
    ]);
    expect(quietStatement(quiet)).toMatchObject({
      opening: 150_000,
      closing: 150_000,
    });
  });

  it.each<[string, string[]]>([
    ["it has a row", first],
    ["its balance moved", end],
    [
      "money went in and out",
      [
        ...head(CURRENT, "CURRENT", "0.00"),
        ...summary("0.00", "75.00", "75.00", "0.00"),
      ],
    ],
    [
      "an amount stands on a line not understood",
      [...empty, "Nov the third   CASH   75.00"],
    ],
    ["no closing balance is printed", head(CURRENT, "CURRENT", "0.00")],
    ["no period is printed", empty.filter((l) => !l.includes("From"))],
  ])("is not claimed when %s", (_name, page) => {
    expect(quietStatement(pages(page))).toBeNull();
  });
});
