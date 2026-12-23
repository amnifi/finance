import { describe, expect, it } from "vitest";
import {
  buildGmailQuery,
  describeMailGroup,
  type MailGroup,
  type MailRule,
  parseMailGroup,
  ruleSenders,
  ruleToGmail,
  senderNamed,
  toAiShape,
} from "./mail-query";

function rule(
  field: MailRule["field"],
  value: string,
  extra: Partial<MailRule> = {},
): MailRule {
  return { type: "rule", id: value, field, negate: false, value, ...extra };
}

function group(
  combinator: MailGroup["combinator"],
  ...children: MailGroup["children"]
): MailGroup {
  return { type: "group", id: combinator, combinator, children };
}

describe("ruleToGmail", () => {
  it("writes address and text fields as operator:value", () => {
    expect(ruleToGmail(rule("from", "alerts@hdfcbank.net"))).toBe(
      "from:alerts@hdfcbank.net",
    );
    expect(ruleToGmail(rule("subject", "debited"))).toBe("subject:debited");
  });

  it("quotes values Gmail would otherwise split or parse", () => {
    expect(ruleToGmail(rule("subject", "card  ending 1234"))).toBe(
      'subject:"card ending 1234"',
    );
    expect(ruleToGmail(rule("from", "no-reply@bank.com"))).toBe(
      'from:"no-reply@bank.com"',
    );
    expect(ruleToGmail(rule("subject", 'say "hi"'))).toBe('subject:"say hi"');
  });

  it("negates with a leading minus", () => {
    expect(ruleToGmail(rule("label", "spam", { negate: true }))).toBe(
      "-label:spam",
    );
  });

  it("handles words, phrases and raw input", () => {
    expect(ruleToGmail(rule("words", "upi debit"))).toBe("(upi debit)");
    expect(ruleToGmail(rule("phrase", "has been debited"))).toBe(
      '"has been debited"',
    );
    expect(ruleToGmail(rule("raw", "from:a OR from:b"))).toBe(
      "(from:a OR from:b)",
    );
  });

  it("formats dates, relative ages and sizes", () => {
    expect(ruleToGmail(rule("after", "2026-04-01"))).toBe("after:2026/04/01");
    expect(ruleToGmail(rule("newer_than", "7", { unit: "d" }))).toBe(
      "newer_than:7d",
    );
    expect(ruleToGmail(rule("larger", "5", { unit: "M" }))).toBe("larger:5M");
  });

  it("drops empty or invalid values", () => {
    expect(ruleToGmail(rule("from", "  "))).toBeNull();
    expect(ruleToGmail(rule("after", "yesterday"))).toBeNull();
    expect(ruleToGmail(rule("in", "nowhere"))).toBeNull();
    expect(ruleToGmail(rule("newer_than", "7", { unit: "w" }))).toBeNull();
  });
});

describe("buildGmailQuery", () => {
  it("joins AND with spaces and OR with OR", () => {
    expect(
      buildGmailQuery(
        group("and", rule("from", "a@x"), rule("has", "attachment")),
      ),
    ).toBe("from:a@x has:attachment");
    expect(
      buildGmailQuery(group("or", rule("from", "a@x"), rule("from", "b@x"))),
    ).toBe("from:a@x OR from:b@x");
  });

  it("parenthesises nested groups and skips empty ones", () => {
    const query = group(
      "and",
      group("or", rule("from", "a@x"), rule("from", "b@x")),
      group("or", rule("subject", "")),
      group("and", rule("is", "unread")),
      rule("category", "updates", { negate: true }),
    );
    expect(buildGmailQuery(query)).toBe(
      "(from:a@x OR from:b@x) is:unread -category:updates",
    );
  });

  it("is empty when nothing is filled in", () => {
    expect(buildGmailQuery(group("and", rule("from", "")))).toBe("");
  });
});

describe("parseMailGroup", () => {
  it("reads nested groups from the AI shape", () => {
    const group = parseMailGroup({
      combinator: "and",
      conditions: [
        {
          combinator: "or",
          conditions: [
            { field: "from", value: "alerts@hdfcbank.net" },
            { field: "from", value: "alerts@icicibank.com" },
          ],
        },
        { field: "newer_than", value: "30d" },
        { field: "category", value: "Promotions", not: true },
      ],
    });
    expect(group && buildGmailQuery(group)).toBe(
      "(from:alerts@hdfcbank.net OR from:alerts@icicibank.com) newer_than:30d -category:promotions",
    );
  });

  it("drops conditions Gmail would not accept", () => {
    const group = parseMailGroup({
      combinator: "or",
      conditions: [
        { field: "sender", value: "x" },
        { field: "in", value: "archive" },
        { field: "after", value: "2026/04/01" },
        { field: "larger", value: 5, unit: "mb" },
      ],
    });
    expect(group && buildGmailQuery(group)).toBe(
      "after:2026/04/01 OR larger:5M",
    );
  });

  it("round-trips through toAiShape", () => {
    const original = group(
      "and",
      rule("subject", "debited", { negate: true }),
      group("or", rule("is", "unread"), rule("older_than", "1", { unit: "y" })),
    );
    const parsed = parseMailGroup(toAiShape(original));
    expect(parsed && buildGmailQuery(parsed)).toBe(buildGmailQuery(original));
  });

  it("rejects garbage", () => {
    expect(parseMailGroup(null)).toBeNull();
    expect(parseMailGroup({ conditions: "from:x" })).toBeNull();
    expect(parseMailGroup({ combinator: "and", conditions: [] })).toBeNull();
  });
});

describe("describeMailGroup", () => {
  it("describes an empty group as every email", () => {
    expect(describeMailGroup(group("and"))).toBe("Every email");
    expect(describeMailGroup(group("and", rule("from", "")))).toBe(
      "Every email",
    );
  });

  it("joins AND rules in a sentence", () => {
    expect(
      describeMailGroup(
        group(
          "and",
          rule("from", "alerts@hdfcbank.net"),
          rule("subject", "debited"),
        ),
      ),
    ).toBe("From alerts@hdfcbank.net and subject has “debited”");
  });

  it("leads OR groups with Any of", () => {
    expect(
      describeMailGroup(group("or", rule("from", "a@x"), rule("from", "b@y"))),
    ).toBe("Any of: from a@x or from b@y");
  });

  it("parenthesises nested groups", () => {
    expect(
      describeMailGroup(
        group(
          "and",
          rule("from", "a@x"),
          group("or", rule("subject", "debit"), rule("subject", "credit")),
        ),
      ),
    ).toBe("From a@x and (subject has “debit” or subject has “credit”)");
  });

  it("words dates, sizes, choices and negation", () => {
    expect(describeMailGroup(group("and", rule("after", "2026-11-01")))).toBe(
      "After 1 Nov 2026",
    );
    expect(
      describeMailGroup(group("and", rule("larger", "2", { unit: "M" }))),
    ).toBe("Larger than 2 MB");
    expect(
      describeMailGroup(group("and", rule("newer_than", "7", { unit: "d" }))),
    ).toBe("Newer than 7 days");
    expect(
      describeMailGroup(
        group("and", rule("category", "promotions", { negate: true })),
      ),
    ).toBe("Not in the promotions category");
    expect(describeMailGroup(group("and", rule("has", "attachment")))).toBe(
      "Has attachment",
    );
    expect(
      describeMailGroup(group("and", rule("is", "unread", { negate: true }))),
    ).toBe("Isn’t unread");
    expect(
      describeMailGroup(group("and", rule("words", "alert", { negate: true }))),
    ).toBe("Doesn’t have “alert”");
  });
});

describe("senders a rule names", () => {
  const rule = (...conditions: unknown[]) =>
    parseMailGroup({ combinator: "and", conditions }) as MailGroup;

  it("collects addresses and domains, not words or exclusions", () => {
    expect(
      ruleSenders(
        rule(
          { field: "from", value: "Alerts@HDFCbank.net" },
          { field: "from", value: "HDFC Bank" },
          { field: "from", value: "spam.example", not: true },
          {
            combinator: "or",
            conditions: [
              { field: "from", value: "@icicibank.com" },
              { field: "subject", value: "axisbank.com" },
            ],
          },
        ),
      ),
    ).toEqual(["alerts@hdfcbank.net", "icicibank.com"]);
  });

  it("matches an address exactly and a domain with its subdomains", () => {
    const senders = ["alerts@hdfcbank.net", "icicibank.com"];
    expect(senderNamed("alerts@hdfcbank.net", senders)).toBe(true);
    expect(senderNamed("other@hdfcbank.net", senders)).toBe(false);
    expect(senderNamed("a@mail.icicibank.com", senders)).toBe(true);
    expect(senderNamed("a@noticicibank.com", senders)).toBe(false);
    expect(senderNamed("icicibank.com@evil.example", senders)).toBe(false);
    expect(senderNamed("a@icicibank.com", [])).toBe(false);
  });
});
