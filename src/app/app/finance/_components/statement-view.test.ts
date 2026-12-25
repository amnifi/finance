import { describe, expect, it } from "vitest";
import {
  anyReading,
  fixFor,
  groupLines,
  listCounts,
  monthOptions,
  pageNumber,
  periodText,
  secretInput,
  sourceChanges,
} from "./statement-view";

const counts = {
  matched: 0,
  added: 0,
  unclear: 0,
  beforeTracking: 0,
  dismissed: 0,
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
    expect(fixFor("reading", source)).toBeNull();
  });

  it("doesn't offer an account the sender already sets", () => {
    expect(fixFor("needs_account", { accountId: "a" })).toBe("retry");
  });

  it("offers nothing once the sender is gone", () => {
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

describe("sourceChanges", () => {
  const before = {
    id: "x",
    sender: "bank.example.com",
    subjectWords: "statement",
    accountId: "a1",
    secretId: null,
  };
  const same = {
    sender: "bank.example.com",
    subjectWords: "statement",
    accountId: "a1",
    secretId: "",
  };

  it("is null when nothing changed", () => {
    expect(sourceChanges(before, same)).toBeNull();
    expect(
      sourceChanges(before, {
        ...same,
        sender: " Bank.Example.com ",
        subjectWords: " statement ",
      }),
    ).toBeNull();
  });

  it("passes only what changed, clearing with null", () => {
    expect(
      sourceChanges(before, { ...same, accountId: "", secretId: "s1" }),
    ).toStrictEqual({ id: "x", accountId: null, secretId: "s1" });
    expect(sourceChanges(before, { ...same, subjectWords: "" })).toStrictEqual({
      id: "x",
      subjectWords: null,
    });
  });

  it("passes every field of a new sender", () => {
    expect(sourceChanges(null, { ...same, accountId: "" })).toStrictEqual({
      sender: "bank.example.com",
      subjectWords: "statement",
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

describe("anyReading", () => {
  it("is true only while one is being read", () => {
    expect(anyReading([{ status: "checked" }])).toBe(false);
    expect(anyReading([{ status: "failed" }, { status: "reading" }])).toBe(
      true,
    );
  });
});
