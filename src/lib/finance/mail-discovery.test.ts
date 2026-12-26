import { describe, expect, it } from "vitest";
import type { AccountChoice } from "./batch";
import {
  commonWording,
  coveringRule,
  type DiscoveryMail,
  draftSuggestion,
  groupSenders,
  maskSubject,
  readPicks,
  readPrefill,
  senderOf,
  suggestAccount,
} from "./mail-discovery";
import { buildGmailQuery, parseMailGroup } from "./mail-query";
import { parseStatementRule } from "./statement-rule";

let next = 0;
const mail = (from: string, subject: string): DiscoveryMail => ({
  id: `m${++next}`,
  from,
  subject,
  date: new Date(Date.UTC(2026, 10, 1) + next * 60_000).toISOString(),
});

const account = (over: Partial<AccountChoice>): AccountChoice => ({
  id: "a1",
  name: "Main",
  last4: "1234",
  type: "savings",
  bank: "HDFC Bank",
  balance: 0,
  currency: "INR",
  ...over,
});

const HDFC = "HDFC Bank <alerts@hdfcbank.net>";
const OWN = "me@example.org";

describe("senderOf", () => {
  it.each([
    [HDFC, "alerts@hdfcbank.net"],
    ["Alerts@HDFCBank.net", "alerts@hdfcbank.net"],
    ['"x <fake@icicibank.com>" <a@evil.com>', "a@evil.com"],
    ["a <a@b.com> <c@d.com>", null],
    ["HDFC Bank", null],
    ["x <a b@hdfcbank.net>", null],
    ['x <a"OR"b@hdfcbank.net>', null],
    ["x <alerts@co.in>", null],
    ["", null],
  ])("reads %s as %s", (from, sender) => {
    expect(senderOf(from)).toBe(sender);
  });
});

describe("groupSenders", () => {
  it("leaves out people, the owner and mail with no usable sender", () => {
    const groups = groupSenders(
      [
        mail("Asha <asha@gmail.com>", "credited you"),
        mail(OWN, "debited"),
        mail("nobody", "debited"),
        mail("ICICI <a@icicibank.com>", "debited"),
        mail(HDFC, "one debited"),
        mail(HDFC, "two debited"),
      ],
      "alerts",
      OWN,
    );
    expect(groups.map((g) => [g.id, g.sender, g.label])).toEqual([
      ["alerts-1", "alerts@hdfcbank.net", "HDFC Bank"],
      ["alerts-2", "a@icicibank.com", "ICICI"],
    ]);
    expect(groups[0].mails[0].subject).toBe("two debited");
  });
});

describe("maskSubject", () => {
  it("takes out numbers, addresses and the owner's names", () => {
    const masked = maskSubject(
      "Dear ASHA, Rs.1,250.50 debited from A/c XX1234 on 01-10-2026 to asha@okaxis",
      ["Asha Rao"],
    );
    expect(masked).not.toMatch(/\d|asha|okaxis/i);
    expect(masked).toContain("debited from");
  });

  it("copes with names that hold regex syntax", () => {
    expect(maskSubject("hello (abc)", ["(abc", "a.*b"])).toBe("hello ([name])");
  });
});

describe("readPicks", () => {
  const groups = groupSenders(
    [mail(HDFC, "Alert: Rs. 500 debited from your account")],
    "alerts",
    OWN,
  );

  it("keeps only listed senders and words their emails hold", () => {
    const picks = readPicks(
      {
        senders: [
          { id: "alerts-9", bank: "Evil", phrases: ["debited"] },
          { id: "evil@evil.com", bank: "Evil", phrases: [] },
          null,
          {
            id: "alerts-1",
            bank: 'HDFC Bank <script> "from:evil" 1800-123',
            phrases: ["Debited from", "500", "wire me money", 7, "debit"],
          },
          { id: "alerts-1", bank: "Second answer", phrases: [] },
        ],
      },
      groups,
    );
    expect([...(picks ?? [])]).toEqual([
      [
        "alerts-1",
        {
          bank: expect.stringMatching(/^HDFC Bank/),
          phrases: ["debited from"],
        },
      ],
    ]);
    expect(picks?.get("alerts-1")?.bank).not.toMatch(/[<>":\d]/);
  });

  it.each([null, {}, [], { senders: "all" }, "text"])(
    "reads %j as no answer",
    (answer) => expect(readPicks(answer, groups)).toBeNull(),
  );

  it("tells an empty answer from none", () => {
    expect(readPicks({ senders: [] }, groups)?.size).toBe(0);
  });
});

describe("commonWording", () => {
  it("uses the fewest words that take every subject", () => {
    expect(
      commonWording(["Rs 5 debited", "Rs 6 credited", "UPI debited"], "alerts"),
    ).toEqual(["debited", "credited"]);
    expect(commonWording(["Your E-Statement"], "statements")).toEqual([
      "statement",
    ]);
  });

  it("narrows by nothing when a subject has none of them", () => {
    expect(commonWording(["Rs 5 debited", "Hello"], "alerts")).toEqual([]);
  });
});

describe("draftSuggestion", () => {
  it("builds conditions both editors take, and counts what they match", () => {
    const [group] = groupSenders(
      [
        mail(HDFC, "Rs 5 debited"),
        mail(HDFC, "Rs 6 credited"),
        mail(HDFC, "UPI help"),
      ],
      "alerts",
      OWN,
    );
    const draft = draftSuggestion(
      group,
      { bank: "HDFC Bank", phrases: ["debited", "credited"] },
      [],
    );
    expect(draft).toMatchObject({
      name: "HDFC Bank alerts",
      sampled: 3,
      matched: 2,
      accountId: null,
    });
    const parsed = parseMailGroup(draft.conditions);
    expect(parsed && buildGmailQuery(parsed)).toBe(
      "from:alerts@hdfcbank.net (subject:debited OR subject:credited)",
    );
    expect(parseStatementRule(draft.conditions).ok).toBe(true);
  });

  it("falls back to common wording when the model gave no usable words", () => {
    const [group] = groupSenders([mail(HDFC, "Rs 5 debited")], "alerts", OWN);
    const pick = { bank: null, phrases: [] };
    expect(draftSuggestion(group, pick, [])).toMatchObject({
      name: "HDFC Bank alerts",
      phrases: ["debited"],
    });
  });
});

describe("suggestAccount", () => {
  const from = (subjects: string[], bank = "HDFC Bank") => ({
    bank,
    sender: "statements@hdfcbank.net",
    subjects,
  });
  const savings = account({});
  const card = account({ id: "a2", type: "credit_card", last4: "9876" });
  const other = account({ id: "a3", bank: "ICICI Bank", last4: "5555" });

  it("takes the only account at the bank", () => {
    expect(suggestAccount(from(["Statement"]), [savings, other])).toBe("a1");
    expect(suggestAccount(from(["Statement"], "Whoever"), [savings])).toBe(
      "a1",
    );
  });

  it("tells several apart by last four, then by kind", () => {
    const both = [savings, card];
    expect(suggestAccount(from(["Statement XX9876"]), both)).toBe("a2");
    expect(suggestAccount(from(["Credit Card statement"]), both)).toBe("a2");
  });

  it("guesses nothing when unsure", () => {
    expect(suggestAccount(from(["Statement"]), [savings, card])).toBeNull();
    expect(suggestAccount(from(["Statement"]), [other])).toBeNull();
    const unnamed = account({ bank: null, name: "Savings Account" });
    expect(suggestAccount(from(["Statement"]), [unnamed])).toBeNull();
  });
});

describe("readPrefill", () => {
  const prefill = {
    kind: "alerts",
    name: "HDFC Bank alerts",
    sender: "alerts@hdfcbank.net",
    phrases: ["debited"],
    accountId: null,
  };

  it("rebuilds the conditions rather than trusting any", () => {
    const read = readPrefill(
      { ...prefill, conditions: "anything", phrases: ["debited", "Rs 5", 4] },
      "alerts",
    );
    expect(read).toEqual({
      name: "HDFC Bank alerts",
      accountId: null,
      conditions: {
        combinator: "and",
        conditions: [
          { field: "from", value: "alerts@hdfcbank.net" },
          { field: "subject", value: "debited" },
        ],
      },
    });
  });

  it.each([
    null,
    "text",
    { ...prefill, kind: "statements" },
    { ...prefill, sender: "co.in" },
    { ...prefill, sender: "a@b.com OR from:c@d.com" },
    { ...prefill, sender: 5 },
  ])("refuses %j", (input) => {
    expect(readPrefill(input, "alerts")).toBeNull();
  });
});

describe("coveringRule", () => {
  it("finds a rule of the same kind by address or domain", () => {
    const rules = {
      alerts: [{ name: "HDFC", senders: ["hdfcbank.net"] }],
      statements: [],
    };
    const sender = "alerts@hdfcbank.net";
    expect(coveringRule({ kind: "alerts", sender }, rules)).toBe("HDFC");
    expect(coveringRule({ kind: "statements", sender }, rules)).toBeNull();
  });
});
