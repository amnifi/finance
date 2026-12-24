/**
 * What the Mail pages say about a rule and about the automation as a whole.
 * Pure, so the server pages and the client views share one answer.
 */

/** The one choice a rule offers, stored as `autoImport` and `autoConfirm`. */
export type RuleMode = "off" | "review" | "auto";

const RANK: Record<RuleMode, number> = { off: 0, review: 1, auto: 2 };

export function modeOf(rule: {
  autoImport: boolean;
  autoConfirm: boolean;
}): RuleMode {
  if (!rule.autoImport) return "off";
  return rule.autoConfirm ? "auto" : "review";
}

/**
 * The writes a save needs, in a safe order: a mode is lowered before the
 * conditions change and raised after, so new conditions never run under a
 * more trusting mode than the person chose for them.
 */
export function ruleSaveSteps(
  conditionsChanged: boolean,
  from: RuleMode,
  to: RuleMode,
): ("conditions" | "mode")[] {
  const conditions = conditionsChanged ? (["conditions"] as const) : [];
  if (from === to) return [...conditions];
  return RANK[to] < RANK[from]
    ? ["mode", ...conditions]
    : [...conditions, "mode"];
}

type RunFacts = {
  mailboxEmail: string;
  outcome: string;
  imported: number;
  failed: number;
};

/**
 * Whether bank emails are becoming transactions. `stopped` says the latest
 * run ended early for a reason other than an account that needs reconnecting,
 * which is listed as its own problem.
 */
export function mailHealth(
  mailboxes: readonly { email: string; status: string }[],
  rulesOn: number,
  latest: RunFacts | null,
): { state: "working" | "attention" | "off"; stopped: boolean } {
  const broken = mailboxes.filter((m) => m.status !== "active");
  const stopped =
    rulesOn > 0 &&
    latest !== null &&
    latest.outcome !== "ok" &&
    !broken.some((m) => m.email === latest.mailboxEmail);
  if (stopped || broken.length > 0) return { state: "attention", stopped };
  return { state: rulesOn > 0 ? "working" : "off", stopped };
}

export function isProblemRun(run: RunFacts): boolean {
  return run.outcome !== "ok" || run.failed > 0;
}

/** Worth showing in History without asking for every check. */
export function isNotableRun(run: RunFacts): boolean {
  return run.imported > 0 || isProblemRun(run);
}

/** The newest run in which a rule added something; `runs` is newest first. */
export function lastAdded(
  ruleId: string,
  runs: readonly {
    startedAt: string;
    queries: readonly { queryId: string; imported: number }[];
  }[],
): { count: number; startedAt: string } | null {
  for (const run of runs) {
    const log = run.queries.find((q) => q.queryId === ruleId);
    if (log && log.imported > 0) {
      return { count: log.imported, startedAt: run.startedAt };
    }
  }
  return null;
}
