import { describe, expect, it } from "vitest";
import {
  parseStatementRule,
  statementSearch,
  statementSenders,
} from "./statement-rule";

const from = (value: string) => ({ field: "from", value });
const subject = (value: string) => ({ field: "subject", value });
const all = (...conditions: unknown[]) => ({ combinator: "and", conditions });
const any = (...conditions: unknown[]) => ({ combinator: "or", conditions });

function search(conditions: unknown): string {
  const rule = parseStatementRule(conditions);
  if (!rule.ok) throw new Error(rule.error);
  return statementSearch(rule.group);
}

describe("statementSearch", () => {
  it("keeps an OR inside its own brackets", () => {
    expect(search(any(from("a.example.com"), from("b.example.com")))).toBe(
      "(from:a.example.com OR from:b.example.com) has:attachment filename:pdf",
    );
  });

  it("matches subject words apart, not as a phrase", () => {
    expect(
      search(all(from("example.com"), subject("card"), subject("statement"))),
    ).toBe(
      "(from:example.com subject:card subject:statement) has:attachment filename:pdf",
    );
  });
});

describe("parseStatementRule", () => {
  it.each([
    "alerts@example.com",
    "Alerts.Card+in@Mail.Example.COM",
    "example.com",
    "  HDFCBank.net ",
    "hdfc.bank.in",
    "my-bank.co.in",
    "@example.com",
  ])("accepts From %j", (sender) => {
    expect(parseStatementRule(all(from(sender))).ok).toBe(true);
  });

  it.each([
    "",
    "com",
    "co.in",
    "gen.in",
    "bank.in",
    "com.au",
    "alerts@com.au",
    "*@co.in",
    "*.example.com",
    "HDFC Bank",
    "HDFC Bank <alerts@example.com>",
    "alerts @example.com",
    "example.com OR from:evil.com",
    "a@b@example.com",
    "example..com",
    "example.com.",
    "-example.com",
    "10.0.0.1",
    `${"a".repeat(251)}.com`,
  ])("refuses From %j", (sender) => {
    expect(parseStatementRule(all(from(sender))).ok).toBe(false);
  });

  it("needs a From that names who to trust", () => {
    for (const rule of [
      null,
      {},
      all(),
      all(subject("statement")),
      all({ ...from("example.com"), not: true }),
      all({ field: "raw", value: "from:example.com" }),
    ]) {
      expect(parseStatementRule(rule).ok).toBe(false);
    }
  });

  it("refuses a shared ending beside a bank's own domain", () => {
    const rule = parseStatementRule(any(from("example.com"), from("co.in")));
    expect(rule).toMatchObject({ ok: false });
    expect(!rule.ok && rule.error).toContain("co.in");
  });

  it.each(["a) OR (b", "(a", "a}", '"a', "{a)"])(
    "refuses the raw query %j, which could escape its brackets",
    (value) => {
      const raw = { field: "raw", value };
      expect(parseStatementRule(all(from("example.com"), raw)).ok).toBe(false);
      expect(parseStatementRule(all(from("example.com"), any(raw))).ok).toBe(
        false,
      );
    },
  );

  it("takes a raw query that closes", () => {
    const raw = { field: "raw", value: 'subject:(a OR b) "c)" {d e}' };
    expect(parseStatementRule(all(from("example.com"), raw)).ok).toBe(true);
  });
});

describe("conditions that can't be used", () => {
  it.each([
    { field: "nonsense", value: "x" },
    { field: "after", value: "yesterday" },
    { field: "has", value: "wings" },
  ])("refuses %j rather than widening the rule", (bad) => {
    expect(parseStatementRule(all(from("example.com"), bad)).ok).toBe(false);
  });

  it("refuses more than the builder holds", () => {
    const many = Array.from({ length: 41 }, () => subject("a"));
    expect(parseStatementRule(all(from("example.com"), ...many)).ok).toBe(
      false,
    );
  });

  it("leaves out rows not filled in yet", () => {
    expect(search(all(from("example.com"), subject(" "), subject('"')))).toBe(
      "(from:example.com) has:attachment filename:pdf",
    );
  });
});

describe("statementSenders", () => {
  it("names every From in the rule, and none it leaves out", () => {
    expect(
      statementSenders(
        all(any(from("A@Example.com"), from("b.example.com")), {
          ...from("c.example.com"),
          not: true,
        }),
      ),
    ).toEqual(["a@example.com", "b.example.com"]);
  });

  it("trusts nobody when the stored rule isn't valid", () => {
    expect(statementSenders({ sender: "example.com" })).toEqual([]);
  });
});
