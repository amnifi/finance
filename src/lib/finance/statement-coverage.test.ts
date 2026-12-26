import { describe, expect, it } from "vitest";
import { assessStatementCoverage } from "./statement-coverage";

const account = { id: "a1", name: "Everyday", type: "savings" };
const source = {
  id: "s1",
  name: "Bank mail",
  enabled: true,
  accountId: "a1",
  accountName: "Everyday",
};
const statement = (periodEnd: string, receivedDay = periodEnd) => ({
  accountId: "a1",
  receivedDay,
  periodStart: null,
  periodEnd,
  status: "checked",
});
const assess = (
  statements: ReturnType<typeof statement>[],
  today = "2025-05-20",
) =>
  assessStatementCoverage({
    sources: [source],
    accounts: [account],
    statements,
    today,
  });

describe("statement coverage estimates", () => {
  it("uses checked PDF mappings for automatic rules, including paused rules", () => {
    for (const enabled of [true, false]) {
      const items = assessStatementCoverage({
        sources: [{ ...source, enabled, accountId: null, accountName: null }],
        accounts: [account, { ...account, id: "a2" }],
        statements: ["a1", "a2"].map((accountId) => ({
          ...statement("2025-01-31"),
          sourceId: source.id,
          accountId,
        })),
        today: "2025-02-01",
      });
      expect(items.map((i) => i.kind)).toEqual(
        enabled ? ["no_history", "no_history"] : ["paused", "paused"],
      );
    }
  });
  it("does not infer a schedule from fewer than three monthly periods", () => {
    expect(
      assess([statement("2025-01-31"), statement("2025-02-28")]),
    ).toMatchObject([{ kind: "no_history" }]);
  });

  it("flags an overdue cycle after the ten day tolerance", () => {
    expect(
      assess([
        statement("2025-01-31"),
        statement("2025-02-28"),
        statement("2025-03-31"),
      ]),
    ).toMatchObject([{ kind: "overdue", expectedMonth: "2025-04" }]);
  });

  it("shows a missing month only when later monthly history resumes", () => {
    expect(
      assess([
        statement("2025-01-31"),
        statement("2025-02-28"),
        statement("2025-04-30"),
      ]).filter((item) => item.kind === "missing"),
    ).toMatchObject([{ kind: "missing", expectedMonth: "2025-03" }]);
  });

  it("estimates month end through February and allows ten days", () => {
    const dates = ["2024-12-31", "2025-01-31", "2025-02-28"].map((day) =>
      statement(day),
    );
    expect(assess(dates, "2025-04-10")).toMatchObject([
      {
        kind: "expected",
        expectedMonth: "2025-03",
        detail: expect.stringContaining("2025-03-31"),
      },
    ]);
    expect(assess(dates, "2025-04-11")[0].kind).toBe("overdue");
  });
  it("lists consecutive missing months only once for a shared account", () => {
    const dates = ["2025-01-31", "2025-02-28", "2025-05-31"].map((day) =>
      statement(day),
    );
    expect(
      assess(dates, "2025-06-02")
        .filter((i) => i.kind === "missing")
        .map((i) => i.expectedMonth),
    ).toEqual(["2025-03", "2025-04"]);
  });
  it("distinguishes paused, unmapped, and uncovered records", () => {
    const result = assessStatementCoverage({
      sources: [
        source,
        { ...source, id: "s2", enabled: false },
        { ...source, id: "s3", accountId: null },
      ],
      accounts: [account, { id: "a2", name: "Reserve", type: "current" }],
      statements: [],
      today: "2025-05-20",
    });
    expect(result.map((item) => item.kind)).toEqual([
      "paused",
      "unmapped",
      "uncovered",
      "no_history",
    ]);
  });

  it("ignores non-monthly statement types and unchecked PDFs", () => {
    const result = assessStatementCoverage({
      sources: [source],
      accounts: [{ ...account, type: "fixed_deposit" }],
      statements: [],
      today: "2025-05-20",
    });
    expect(result).toEqual([]);
  });
});
