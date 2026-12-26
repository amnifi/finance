import { dayInMonth } from "./cards";
import { daysBetween, shiftMonth } from "./cycle";
/** Estimates monthly statement coverage from mail received and statement periods. */
export type CoverageStatement = {
  sourceId?: string | null;
  accountId: string | null;
  receivedDay: string;
  periodStart: string | null;
  periodEnd: string | null;
  status: string;
};

export type CoverageSource = {
  id: string;
  name: string;
  enabled: boolean;
  accountId: string | null;
  accountName: string | null;
};

export type CoverageAccount = { id: string; name: string; type: string };

export type CoverageItem = {
  kind:
    | "overdue"
    | "expected"
    | "missing"
    | "no_history"
    | "paused"
    | "unmapped"
    | "uncovered";
  accountId: string | null;
  accountName: string | null;
  sourceId: string | null;
  sourceName: string | null;
  expectedMonth?: string;
  lastReceivedDay?: string;
  detail: string;
};

const ELIGIBLE = new Set(["savings", "current", "credit_card"]);

const LATE_DAYS = 10;

function monthOf(day: string): string {
  return day.slice(0, 7);
}

/**
 * One account/source has monthly evidence only after three checked statements
 * with periods ending in distinct months. Delivery is considered late ten
 * days after the next expected period-end day; no calendar date is fabricated
 * from one receipt. Missing cycles are shown only inside an evidenced run.
 */
export function assessStatementCoverage({
  sources,
  accounts,
  statements,
  today,
}: {
  sources: CoverageSource[];
  accounts: CoverageAccount[];
  statements: CoverageStatement[];
  today: string;
}): CoverageItem[] {
  const items: CoverageItem[] = [];
  const eligible = accounts.filter((account) => ELIGIBLE.has(account.type));
  const enabledByAccount = new Map<string, CoverageSource[]>();
  // An automatic rule can identify several accounts from checked PDFs.
  const mapped = sources.flatMap((source) => {
    if (source.accountId) return [source];
    const ids = new Set(
      statements
        .filter((s) => s.sourceId === source.id && s.status === "checked")
        .map((s) => s.accountId),
    );
    const known = eligible.filter((a) => ids.has(a.id));
    return known.length
      ? known.map((a) => ({ ...source, accountId: a.id, accountName: a.name }))
      : [source];
  });
  for (const source of mapped) {
    if (!source.enabled) {
      items.push({
        kind: "paused",
        accountId: source.accountId,
        accountName: source.accountName,
        sourceId: source.id,
        sourceName: source.name,
        detail:
          "This statement rule is paused, so new mail is not being checked.",
      });
    } else if (!source.accountId) {
      items.push({
        kind: "unmapped",
        accountId: null,
        accountName: null,
        sourceId: source.id,
        sourceName: source.name,
        detail:
          "This rule detects accounts from the PDF. Monthly tracking starts once a checked statement identifies an account.",
      });
    } else {
      const current = enabledByAccount.get(source.accountId) ?? [];
      current.push(source);
      enabledByAccount.set(source.accountId, current);
    }
  }
  for (const account of eligible) {
    const accountSources = enabledByAccount.get(account.id) ?? [];
    if (accountSources.length === 0) {
      if (mapped.some((s) => s.accountId === account.id)) continue;
      items.push({
        kind: "uncovered",
        accountId: account.id,
        accountName: account.name,
        sourceId: null,
        sourceName: null,
        detail: "No enabled statement rule is mapped to this account.",
      });
      continue;
    }
    const relevant = statements.filter(
      (statement) =>
        statement.accountId === account.id &&
        statement.status === "checked" &&
        statement.periodEnd,
    );
    // Sources sharing an account feed one coverage history; report it once.
    const source = accountSources[0];
    const ends = [
      ...new Set(relevant.map((statement) => statement.periodEnd as string)),
    ].sort();
    const months = [...new Set(ends.map(monthOf))];
    const consecutive = months
      .slice(1)
      .filter((month, i) => month === shiftMonth(months[i], 1)).length;
    // Repeated monthly evidence avoids treating annual, irregular, or one-off statements as monthly.
    if (months.length < 3 || consecutive < 1) {
      items.push({
        kind: "no_history",
        accountId: account.id,
        accountName: account.name,
        sourceId: source.id,
        sourceName: source.name,
        detail: "Receipts do not yet show a reliable monthly pattern.",
      });
      continue;
    }
    const latestEnd = ends.at(-1);
    if (!latestEnd) continue;
    const latestMonth = monthOf(latestEnd);
    const expectedMonth = shiftMonth(latestMonth, 1);
    const expectedDay = dayInMonth(
      expectedMonth,
      ends.slice(-3).every((end) => dayInMonth(monthOf(end), 31) === end)
        ? 31
        : Number(latestEnd.slice(8, 10)),
    );
    const lastReceivedDay = relevant
      .map((statement) => statement.receivedDay)
      .sort()
      .at(-1);
    if (!lastReceivedDay) continue;
    for (let i = 1; i < months.length; i++) {
      // Bound the lookback to the same 24 months the app can import.
      const first = shiftMonth(monthOf(today), -24);
      const start = shiftMonth(months[i - 1], 1);
      for (
        let missingMonth = start < first ? first : start;
        missingMonth < months[i] && missingMonth <= monthOf(today);
        missingMonth = shiftMonth(missingMonth, 1)
      ) {
        items.push({
          kind: "missing",
          accountId: account.id,
          accountName: account.name,
          sourceId: source.id,
          sourceName: source.name,
          expectedMonth: missingMonth,
          lastReceivedDay,
          detail: `No checked statement period was found for ${missingMonth}, between two known periods.`,
        });
      }
    }
    const late = daysBetween(expectedDay, today) > LATE_DAYS;
    items.push({
      kind: late ? "overdue" : "expected",
      accountId: account.id,
      accountName: account.name,
      sourceId: source.id,
      sourceName: source.name,
      expectedMonth,
      lastReceivedDay,
      detail: !late
        ? `Next period estimated to end around ${expectedDay}. Allow ${LATE_DAYS} days for delivery.`
        : `A statement period ending around ${expectedDay} has not been checked. The estimate allows ${LATE_DAYS} days after that date.`,
    });
  }
  const urgency = {
    overdue: 0,
    missing: 1,
    paused: 2,
    unmapped: 3,
    uncovered: 4,
    no_history: 5,
    expected: 6,
  };
  return items.sort((a, b) => urgency[a.kind] - urgency[b.kind]);
}
