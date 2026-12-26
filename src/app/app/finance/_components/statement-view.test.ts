import { describe, expect, it } from "vitest";
import {
  attempt,
  balanceLabels,
  booksText,
  changeText,
  compareText,
  confirmMove,
  correctMove,
  countAction,
  DISCONNECTED,
  deleteMove,
  effectText,
  emptySteps,
  entryHref,
  fixFor,
  focusAfter,
  groupLines,
  lastCheckedText,
  listCounts,
  monthOptions,
  nextToFocus,
  openItems,
  openText,
  overviewDetail,
  pageNumber,
  periodText,
  problemShown,
  problemText,
  REMOVED_SENDER,
  readAmount,
  readingNotice,
  readingShown,
  reconciliationState,
  retryBlocked,
  ruleChanges,
  runningText,
  secretInput,
  sidedAmount,
  startNotice,
  statementTitle,
  watchAfterSave,
} from "./statement-view";

const counts = {
  matched: 0,
  added: 0,
  unclear: 0,
  beforeTracking: 0,
  dismissed: 0,
  addedToReview: 0,
};

describe("listCounts", () => {
  it("leaves out zero and unknown counts", () => {
    expect(
      listCounts({ counts: { ...counts, matched: 42 }, booksOnly: null }),
    ).toEqual([{ kind: "matched", text: "42 matched" }]);
    expect(listCounts({ counts, booksOnly: 0 })).toEqual([]);
  });

  it("says each count in the order of the sketch", () => {
    const all = listCounts({
      counts: { ...counts, matched: 1, added: 3, unclear: 2 },
      booksOnly: 2,
    });
    expect(all.map((c) => c.text)).toEqual([
      "1 matched",
      "3 added",
      "2 unclear matches",
      "2 in your books, not on the statement",
    ]);
  });
});

describe("groupLines", () => {
  const line = (outcome: string, transaction: object | null = null) => ({
    outcome: outcome as "unclear",
    transaction: transaction as never,
  });

  it("asks about unclear lines and ones whose transaction was deleted", () => {
    const lines = [
      line("unclear"),
      line("added"),
      line("matched"),
      line("added", {}),
      line("matched", {}),
      line("before_tracking"),
      line("dismissed"),
    ];
    const groups = groupLines(lines);
    expect(groups.choose).toEqual(lines.slice(0, 3));
    expect(groups.added).toEqual([lines[3]]);
    expect(groups.matched).toEqual([lines[4]]);
    expect(groups.beforeTracking).toEqual([lines[5]]);
    expect(groups.dismissed).toEqual([lines[6]]);
  });
});

describe("fixFor", () => {
  const source = { accountId: null };

  it("offers what each status needs", () => {
    expect(fixFor("needs_password", source)).toBe("password");
    expect(fixFor("needs_account", source)).toBe("account");
    expect(fixFor("failed", source)).toBe("retry");
    expect(fixFor("unreadable", source)).toBe("retry");
    expect(fixFor("not_balanced", source)).toBe("retry");
    expect(fixFor("checked", source)).toBeNull();
    // One whose read never queued would otherwise wait with nothing to press.
    expect(fixFor("reading", source)).toBe("retry");
  });

  it("offers an account even when the rule sets one", () => {
    // The statement may name a different one; the choice is for it alone.
    expect(fixFor("needs_account", { accountId: "a" })).toBe("account");
  });

  it("offers nothing once the rule is gone", () => {
    expect(fixFor("needs_password", null)).toBeNull();
  });
});

describe("secretInput", () => {
  it("leaves the value out when editing with an empty field", () => {
    expect(secretInput("s1", "HDFC", "")).toStrictEqual({
      id: "s1",
      name: "HDFC",
    });
  });

  it("never trims the value", () => {
    expect(secretInput("s1", "HDFC", "  ").value).toBe("  ");
    expect(secretInput(null, "HDFC", " p ").value).toBe(" p ");
  });

  it("sends an empty value for a new secret, to be refused", () => {
    expect(secretInput(null, "HDFC", "").value).toBe("");
  });
});

describe("ruleChanges", () => {
  const conditions = {
    combinator: "and",
    conditions: [{ field: "from", value: "bank.example.com" }],
  };
  const before = {
    id: "x",
    name: "Bank",
    conditions,
    accountId: "a1",
    secretId: null,
  };
  const same = { name: "Bank", conditions, accountId: "a1", secretId: "" };

  it("is null when nothing changed, a blank row or key order included", () => {
    expect(ruleChanges(before, same)).toBeNull();
    expect(
      ruleChanges(before, {
        ...same,
        name: " Bank ",
        conditions: {
          conditions: [
            { value: "bank.example.com", field: "from" },
            { field: "subject", value: "" },
          ],
          combinator: "and",
        },
      }),
    ).toBeNull();
  });

  it("passes only what changed, clearing with null", () => {
    expect(
      ruleChanges(before, { ...same, accountId: "", secretId: "s1" }),
    ).toStrictEqual({ id: "x", accountId: null, secretId: "s1" });
    const other = {
      combinator: "and",
      conditions: [{ field: "from", value: "other.example.com" }],
    };
    expect(ruleChanges(before, { ...same, conditions: other })).toStrictEqual({
      id: "x",
      conditions: other,
    });
  });

  it("passes every field of a new rule", () => {
    expect(ruleChanges(null, { ...same, accountId: "" })).toStrictEqual({
      name: "Bank",
      conditions,
      accountId: null,
      secretId: null,
    });
  });
});

describe("monthOptions", () => {
  it("goes from this month back 24 months", () => {
    const months = monthOptions("2026-02-10");
    expect(months).toHaveLength(25);
    expect(months[0]).toEqual({ value: "2026-02", label: "February 2026" });
    expect(months[2].value).toBe("2025-12");
    expect(months[24].value).toBe("2024-02");
  });
});

describe("periodText", () => {
  it("says the month once when both days share it", () => {
    expect(periodText("2026-11-01", "2026-11-30")).toBe("1–30 Nov 2026");
  });

  it("says both days in full across months", () => {
    expect(periodText("2026-10-28", "2026-11-27")).toBe(
      "28 Oct 2026 – 27 Nov 2026",
    );
  });

  it("is null without both days", () => {
    expect(periodText(null, "2026-11-30")).toBeNull();
  });
});

describe("pageNumber", () => {
  it("reads a positive whole number, else the first page", () => {
    expect(pageNumber("3")).toBe(3);
    for (const bad of [undefined, "0", "-1", "1.5", "x", ["2"]]) {
      expect(pageNumber(bad)).toBe(1);
    }
  });
});

describe("problemText", () => {
  const removed = { status: "needs_password" as const, sourceId: null };

  it("says one thing: what went wrong, else what to do", () => {
    const at = { status: "failed" as const, sourceId: "s" };
    expect(problemText({ ...at, error: "Broke." }, "Read it again.")).toBe(
      "Broke.",
    );
    expect(problemText({ ...at, error: null }, "Read it again.")).toBe(
      "Read it again.",
    );
    expect(problemText({ ...at, error: null })).toBe("No reason was recorded.");
  });

  it("doesn't ask for a password once the rule is gone", () => {
    expect(problemText({ ...removed, error: "Choose a password." })).toBe(
      REMOVED_SENDER,
    );
  });
});

describe("retryBlocked", () => {
  const blank = { secretId: "", accountId: "", ruleSecretId: null };

  it("waits for a secret when the rule has none", () => {
    expect(retryBlocked("password", blank)).toBe(true);
    expect(retryBlocked("password", { ...blank, secretId: "s" })).toBe(false);
    expect(retryBlocked("password", { ...blank, ruleSecretId: "s" })).toBe(
      false,
    );
  });

  it("waits while a new secret is unsaved", () => {
    expect(
      retryBlocked("password", {
        ...blank,
        secretId: "new",
        ruleSecretId: "s",
      }),
    ).toBe(true);
  });

  it("waits for an account, and never holds a plain retry", () => {
    expect(retryBlocked("account", blank)).toBe(true);
    expect(retryBlocked("account", { ...blank, accountId: "a" })).toBe(false);
    expect(retryBlocked("retry", blank)).toBe(false);
  });
});

describe("nextToFocus", () => {
  const before = ["a", "b", "c"];

  it("takes the next one left, else the first left", () => {
    expect(nextToFocus(before, "b", ["a", "c"])).toBe("c");
    expect(nextToFocus(before, "c", ["a", "b"])).toBe("a");
  });

  it("is null when none is left", () => {
    expect(nextToFocus(before, "a", [])).toBeNull();
  });
});

describe("readingNotice", () => {
  const row = (id: string, status: "reading" | "checked") => ({
    id,
    status,
    mailboxRemoved: false,
  });

  it("speaks when a row seen being read is seen read", () => {
    const first = readingNotice(new Set(), [row("a", "reading")]);
    expect(first.notice).toBe("");
    const second = readingNotice(first.seen, [row("a", "checked")]);
    expect(second.notice).toBe("Finished reading a statement.");
    expect(readingNotice(second.seen, [row("a", "checked")]).notice).toBeNull();
  });

  it("says nothing when that row is merely off the page", () => {
    const { seen } = readingNotice(new Set(), [row("a", "reading")]);
    const away = readingNotice(seen, [row("b", "checked")]);
    expect(away.notice).toBeNull();
    expect(readingNotice(away.seen, [row("a", "checked")]).notice).toBe(
      "Finished reading a statement.",
    );
  });

  it("does not call a disconnected row finished", () => {
    const { seen } = readingNotice(new Set(), [row("a", "reading")]);
    const gone = { ...row("a", "reading"), mailboxRemoved: true };
    expect(readingNotice(seen, [gone]).notice).toBeNull();
  });
});

describe("emptySteps", () => {
  it("starts with Gmail when none is connected", () => {
    expect(emptySteps(false)[0]).toBe("Connect Gmail.");
    expect(emptySteps(false)).toHaveLength(4);
    expect(emptySteps(true)).toHaveLength(3);
  });
});

describe("balanceLabels", () => {
  it("names a card's balances as dues", () => {
    expect(balanceLabels("credit_card")).toEqual(["Previous due", "Total due"]);
    expect(balanceLabels("savings")).toEqual([
      "Opening balance",
      "Closing balance",
    ]);
  });
});

describe("attempt", () => {
  it("passes the result on", async () => {
    expect(await attempt(async () => ({ ok: true }))).toEqual({ ok: true });
  });

  it("turns a thrown error into a plain refusal", async () => {
    const result = await attempt(async () => {
      throw new TypeError("fetch failed");
    });
    expect(result).toEqual({
      ok: false,
      error: "That didn’t work. Check your connection and try again.",
    });
  });
});

describe("countAction", () => {
  const at = {
    accountId: "a",
    counts: { ...counts, added: 2, addedToReview: 1, unclear: 1 },
  };

  it("offers Review only while an added row still waits", () => {
    expect(countAction("added", at)).toBe("review");
    expect(
      countAction("added", {
        ...at,
        counts: { ...at.counts, addedToReview: 0 },
      }),
    ).toBeNull();
    expect(countAction("added", { ...at, accountId: null })).toBeNull();
  });

  it("offers Choose for unclear lines, and Show for entries it lacks", () => {
    expect(countAction("unclear", at)).toBe("choose");
    expect(countAction("matched", at)).toBeNull();
    expect(countAction("books_only", at)).toBe("show");
  });
});

describe("an entry the statement lacks", () => {
  it("is found in Transactions by its day and amount", () => {
    expect(entryHref({ day: "2026-11-14", amount: 259_250 })).toBe(
      "/app/finance/transactions?from=2026-11-14&until=2026-11-14&amount=2592.50",
    );
  });

  const entry = {
    id: "e",
    day: "2026-11-14",
    direction: "debit",
    amount: 259_200,
    currency: "INR",
    type: "transaction",
    recordedAt: "2026-11-14T00:00:00.000Z",
  } as const;
  const period = { periodStart: "2026-11-01", periodEnd: "2026-11-30" };
  const view = (
    books: number,
    check?: number,
    day = "2026-11-20",
    waiting = 0,
  ) => ({
    statements: [
      {
        start: "2026-11-01",
        end: "2026-11-30",
        books,
        bank: 1_000_000,
      },
    ],
    days: [
      ...(check && day <= "2026-11-30" ? [{ day, off: 0, waiting }] : []),
      { day: "2026-11-30", off: books - 1_000_000, waiting },
    ],
    checks: check
      ? [
          {
            id: "c",
            day,
            madeAt: `${day}T00:00:00.000Z`,
            madeDay: day,
            amount: check,
          },
        ]
      : [],
  });

  it("says what a correction changes", () => {
    expect(changeText(entry, { amount: 295_200 })).toMatch(
      /2,592.* to .*2,952/,
    );
    expect(changeText(entry, { direction: "credit" })).toMatch(
      /money in, clearing its category/,
    );
    expect(changeText(entry, { day: "2026-11-25" })).toMatch(/25 Nov/);
  });

  it("puts the books beside the bank", () => {
    expect(booksText(view(1_000_000), period)).toMatchObject({
      note: "Same as the bank",
      agrees: true,
    });
    expect(booksText(view(1_000_400), period)?.note).toMatch(
      /4.* more than the bank/,
    );
    expect(booksText(null, period)).toBeNull();
  });

  it("says what a fix does to the balance", () => {
    expect(
      effectText(
        view(1_036_000),
        period,
        correctMove(entry, { amount: 295_200 }),
      ),
    ).toMatch(/from ₹10,360.* to ₹10,000.*That is what the bank says/);
    expect(effectText(view(1_000_000), period, deleteMove(entry))).toMatch(
      /to ₹12,592.*The bank says ₹10,000/,
    );
    expect(
      effectText(view(1_000_000, 300_000), period, deleteMove(entry)),
    ).toMatch(/stays the same: .*20 Nov.*₹3,000.* found to ₹408.* found/);
    expect(
      effectText(
        view(1_000_000, -259_200, "2026-11-20", -259_200),
        period,
        confirmMove(entry),
      ),
    ).toMatch(/is removed/);
    expect(effectText(null, period, deleteMove(entry))).toBeNull();
  });

  it("still says the statement's day moves when a later check covers it", () => {
    const text = effectText(
      view(1_259_200, -200_000, "2026-12-05", -259_200),
      period,
      confirmMove(entry),
    );
    expect(text).toMatch(/^Your balance today stays the same: .*5 Dec/);
    expect(text).toMatch(
      /On 30 Nov.* from ₹12,592.* to ₹10,000.*That is what the bank says/,
    );
  });
});

describe("a removed Gmail account", () => {
  const statement = {
    status: "needs_password" as const,
    sourceId: "s",
    error: "Choose a password.",
    mailboxRemoved: true,
  };

  it("offers no fix and says how to get it read", () => {
    expect(fixFor("needs_password", { accountId: null }, true)).toBeNull();
    expect(problemText(statement)).toBe(DISCONNECTED);
  });
});

describe("sidedAmount", () => {
  it("says which way the money went", () => {
    expect(sidedAmount(12345, "debit")).toBe("₹123.45 out");
    expect(sidedAmount(100, "credit", "INR")).toBe("₹1 in");
  });
});

describe("focusAfter", () => {
  const chosen = { from: "choose" as const, line: "b", order: ["a", "b", "c"] };
  const dismissed = {
    from: "dismissed" as const,
    line: "x",
    order: ["x", "y"],
  };

  it("moves on from a dismissed choice, not after it", () => {
    expect(
      focusAfter(chosen, { choose: ["a", "c"], dismissed: ["b"] }),
    ).toEqual({ to: "line", id: "c" });
  });

  it("stays on a line that is still there", () => {
    expect(focusAfter(chosen, { choose: ["a", "b"], dismissed: [] })).toEqual({
      to: "line",
      id: "b",
    });
    expect(focusAfter(dismissed, { choose: [], dismissed: ["x"] })).toEqual({
      to: "line",
      id: "x",
    });
  });

  it("goes to the choices heading only after the last choice", () => {
    expect(focusAfter(chosen, { choose: [], dismissed: ["b"] })).toEqual({
      to: "choices",
    });
  });

  it("keeps a dismissed line's focus among the dismissed, else the title", () => {
    expect(focusAfter(dismissed, { choose: ["a"], dismissed: ["y"] })).toEqual({
      to: "line",
      id: "y",
    });
    expect(focusAfter(dismissed, { choose: ["a"], dismissed: [] })).toEqual({
      to: "title",
    });
  });
});

describe("a disconnected statement of a rule that is off", () => {
  it("says to turn the rule on too", () => {
    const statement = {
      status: "failed" as const,
      sourceId: "s",
      error: null,
      mailboxRemoved: true,
    };
    expect(problemText(statement, undefined, true)).toContain(
      "turn this rule on",
    );
    expect(problemText(statement)).toBe(DISCONNECTED);
  });
});

describe("overviewDetail", () => {
  const problem = {
    sourceId: "s",
    ruleName: "a@example.com",
    error: "The lines don’t add up.",
    fix: "Nothing was changed. Try reading it again.",
  };

  it("says nothing was changed when it doesn't balance", () => {
    expect(overviewDetail({ ...problem, status: "not_balanced" })).toBe(
      "The lines don’t add up. Nothing was changed. From a@example.com.",
    );
    expect(
      overviewDetail({ ...problem, status: "not_balanced", error: null }),
    ).toBe("Nothing was changed. Try reading it again. From a@example.com.");
  });

  it("leaves the others as they are", () => {
    expect(overviewDetail({ ...problem, status: "failed" })).toBe(
      "The lines don’t add up. From a@example.com.",
    );
  });
});

describe("lastCheckedText", () => {
  it("says when, or that it hasn't been", () => {
    expect(lastCheckedText("today, 3:00 pm")).toBe(
      "Last checked today, 3:00 pm",
    );
    expect(lastCheckedText(null)).toBe("Not checked yet");
  });
});

describe("startNotice", () => {
  it("says nothing when the work was queued", () => {
    expect(startNotice("rule", true)).toBeNull();
    expect(startNotice("secret", true)).toBeNull();
  });

  it("says what to do when it wasn't", () => {
    expect(startNotice("rule", false)).toContain(
      "Run “Import previous statements” in a few minutes.",
    );
    expect(startNotice("secret", false)).toContain(
      "Use “Try again” on the statement.",
    );
  });

  it("doesn't point a rule that is off at a button it hasn't got", () => {
    expect(startNotice("rule", false, false)).toContain("“Try again”");
  });
});

describe("a removed rule", () => {
  const statement = { status: "failed" as const, sourceId: null, error: null };

  it("says how to get the statement read", () => {
    expect(problemText(statement)).toBe(
      "The rule was removed. Add one like it, then check its older statements.",
    );
  });

  it("names the Gmail account too when that is gone as well", () => {
    expect(problemText({ ...statement, mailboxRemoved: true })).toContain(
      "Connect the account and add the rule again",
    );
  });
});

describe("listCounts of a statement from before the account", () => {
  const before = { ...counts, beforeTracking: 3 };

  it("says so when there is nothing else to count", () => {
    expect(listCounts({ counts: before, booksOnly: 0 })).toEqual([
      { kind: "before_tracking", text: "3 from before you added this account" },
    ]);
  });

  it("stays out of the way beside other counts", () => {
    expect(
      listCounts({ counts: { ...before, matched: 1 }, booksOnly: 0 }),
    ).toEqual([{ kind: "matched", text: "1 matched" }]);
  });
});

describe("problemShown", () => {
  const reading = { status: "reading" as const, mailboxRemoved: false };

  it("offers a way out of reading only after a while, with a button", () => {
    expect(problemShown(reading, "retry", false)).toBe(false);
    expect(problemShown(reading, "retry", true)).toBe(true);
    expect(problemShown(reading, null, true)).toBe(false);
  });

  it("always explains a statement that stopped, never a checked one", () => {
    expect(
      problemShown({ status: "failed", mailboxRemoved: false }, null, false),
    ).toBe(true);
    expect(
      problemShown({ status: "checked", mailboxRemoved: false }, null, true),
    ).toBe(false);
    expect(
      problemShown({ ...reading, mailboxRemoved: true }, null, false),
    ).toBe(true);
  });
});

describe("watchAfterSave", () => {
  it("watches only when a check was started", () => {
    expect(watchAfterSave(true, true)).toBe(true);
    expect(watchAfterSave(true, false)).toBe(false);
    expect(watchAfterSave(false, true)).toBe(false);
  });
});

describe("what a refused statement read", () => {
  const line = {
    day: "2026-12-02",
    description: "SAMPLE STORE",
    direction: "debit" as const,
    amount: 25_000,
    balanceAfter: 975_000,
    expected: null as number | null,
    problem: null as string | null,
  };
  const wrong = { ...line, expected: 900_000, problem: "Doesn’t follow." };
  const fits = {
    label: "Opening Balance",
    side: "opening" as const,
    amount: 1_000_000,
    problem: null as string | null,
  };
  const stray = { ...fits, label: "Total", problem: "No line has this." };
  const reading = {
    readAt: "2026-12-20T06:00:00.000Z",
    balances: [fits, stray],
    lines: [line, wrong],
  };

  it("shows all of it, or only the problems, and counts them", () => {
    expect(readingShown(reading, false)).toEqual({
      balances: [fits, stray],
      lines: [line, wrong],
      problems: 2,
    });
    expect(readingShown(reading, true)).toEqual({
      balances: [stray],
      lines: [wrong],
      problems: 2,
    });
  });

  it("says when an amount or its side wasn't read", () => {
    expect(readAmount(line)).toBe("₹250 out");
    expect(readAmount({ amount: 25_000, direction: null })).toBe("₹250");
    expect(readAmount({ amount: null, direction: "debit" })).toBe("No amount");
  });

  it("puts the expected balance beside the printed one only when they differ", () => {
    expect(runningText(line)).toBe("Balance ₹9,750");
    expect(runningText({ ...line, expected: 975_000 })).toBe("Balance ₹9,750");
    expect(runningText(wrong)).toBe("Balance ₹9,750, expected ₹9,000");
    expect(runningText({ balanceAfter: null, expected: 5 })).toBeNull();
  });
});

describe("an account of a PDF that holds several", () => {
  const row = { accountName: null, accountLast4: null, fileName: "s.pdf" };

  it("is named as the PDF names it until its account is known", () => {
    const accountHint = "Current account ··5678";
    expect(statementTitle({ ...row, accountHint })).toBe(accountHint);
    expect(statementTitle({ ...row, accountHint, accountName: "Shop" })).toBe(
      "Shop",
    );
    expect(statementTitle({ ...row, accountHint: null })).toBe("s.pdf");
  });

  it("can still be read for an account once skipped", () => {
    expect(fixFor("skipped", {})).toBe("account");
    expect(
      problemText({ status: "skipped", error: null, sourceId: "s" }),
    ).toMatch(/^You skipped this account/);
  });
});

describe("reconciliation", () => {
  const counts = {
    matched: 2,
    added: 0,
    unclear: 0,
    beforeTracking: 0,
    dismissed: 0,
    addedToReview: 0,
  };
  const checked = {
    status: "checked" as const,
    mailboxRemoved: false,
    counts,
    booksOnly: 0,
  };

  it("calls a statement whose totals add up reconciled only with nothing open", () => {
    expect(reconciliationState(checked)).toBe("reconciled");
    for (const open of [
      { counts: { ...counts, unclear: 1 } },
      { counts: { ...counts, addedToReview: 1 } },
      { booksOnly: 1 },
    ]) {
      expect(reconciliationState({ ...checked, ...open })).toBe("unresolved");
    }
  });

  it("tells processing from blocked", () => {
    const of = (status: "reading" | "failed" | "skipped", removed = false) =>
      reconciliationState({
        ...checked,
        status,
        mailboxRemoved: removed,
        booksOnly: null,
      });
    expect(of("reading")).toBe("processing");
    expect(of("reading", true)).toBe("blocked");
    expect(
      reconciliationState({ ...checked, status: "reading", sourceId: null }),
    ).toBe("blocked");
    expect(of("failed")).toBe("blocked");
    expect(of("skipped")).toBe("skipped");
    // Checked, but with nothing to compare it with.
    expect(reconciliationState({ ...checked, booksOnly: null })).toBe(
      "blocked",
    );
  });

  it("names each open thing once", () => {
    const open = {
      ...checked,
      counts: { ...counts, unclear: 2, added: 3, addedToReview: 1 },
      booksOnly: 4,
      lost: 1,
    };
    expect(openItems(open).total).toBe(7);
    expect(openText(open)).toBe(
      "2 lines to decide (1 with a deleted entry) · 1 addition to confirm · 4 only in Finance",
    );
  });

  it("says how an entry differs in amount and date", () => {
    const line = {
      amount: 10000,
      direction: "debit" as const,
      day: "2026-12-03",
    };
    expect(compareText(line, line)).toBe("Same amount · same date");
    expect(
      compareText(line, { ...line, amount: 11000, day: "2026-12-04" }),
    ).toBe("₹10 more in Finance · dated 1 day later");
    expect(
      compareText(line, { ...line, direction: "credit", day: "2026-12-01" }),
    ).toBe("Same amount · opposite direction · dated 2 days earlier");
  });
});
