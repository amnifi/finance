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

/** What a run logs when Google refuses the account's access. */
export const ACCESS_LOST_ERROR =
  "Gmail access expired or was revoked. Reconnect the mailbox.";

/**
 * Whether bank emails are becoming transactions. `stopped` says the latest
 * run ended early and nothing has put it right since. An account that needs
 * reconnecting is listed as its own problem instead.
 *
 * A check that finds no new mail leaves no run, so a failed run can stay the
 * latest long after it was fixed. It is over once a later check got through,
 * or, for lost access, once the account is active again. A partial run is
 * different: it keeps its cursor, so the next check always logs a new run.
 */
export function mailHealth(
  mailboxes: readonly {
    email: string;
    status: string;
    lastCheckedAt: string | null;
  }[],
  rulesOn: number,
  latest: (RunFacts & { startedAt: string; error: string | null }) | null,
): { state: "working" | "attention" | "off"; stopped: boolean } {
  const broken = mailboxes.filter((m) => m.status !== "active");
  const recovered =
    latest?.outcome === "failed" &&
    (latest.error === ACCESS_LOST_ERROR ||
      mailboxes.some(
        (m) =>
          m.email === latest.mailboxEmail &&
          m.lastCheckedAt !== null &&
          Date.parse(m.lastCheckedAt) > Date.parse(latest.startedAt),
      ));
  const stopped =
    rulesOn > 0 &&
    latest !== null &&
    latest.outcome !== "ok" &&
    !recovered &&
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
