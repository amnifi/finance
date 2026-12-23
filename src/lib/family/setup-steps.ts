import type { FamilyRole } from "./limits";

/**
 * Which step of the family setup flow a person may see. Pure, so the guard
 * logic is tested without a page: the page reads the facts, asks here, and
 * redirects or renders what comes back. The step lives in the URL, so a
 * refresh or the back button lands on the same step, and every step is
 * re-validated against the person's current state on each request.
 */

export const SETUP_PATH = "/app/organization/setup";
export const FAMILY_PATH = "/app/organization";

export type SetupStep = 1 | 2 | 3 | 4 | 5;

export const SETUP_STEP_TITLES: Record<SetupStep, string> = {
  1: "Name your family",
  2: "Add people",
  3: "Mark new spending",
  4: "Share accounts",
  5: "Done",
};

/** The steps this person goes through. Steps 3 and 4 are about Finance, so
 * someone without the Finance app skips them. */
export function setupSteps(hasFinance: boolean): SetupStep[] {
  return hasFinance ? [1, 2, 3, 4, 5] : [1, 2, 5];
}

/** `?step=` as a step, or null for anything else (missing, repeated, junk). */
export function parseSetupStep(raw: unknown): SetupStep | null {
  if (typeof raw !== "string") return null;
  const n = Number(raw);
  return n === 1 || n === 2 || n === 3 || n === 4 || n === 5 ? n : null;
}

export function setupStepHref(step: SetupStep): string {
  return step === 1 ? SETUP_PATH : `${SETUP_PATH}?step=${step}`;
}

export type SetupFacts = {
  /** The caller's role in their family, or null when they are in none. */
  role: FamilyRole | null;
  /** Whether a site admin lets them create a family. */
  mayCreate: boolean;
  hasFinance: boolean;
  /** Whether a site admin has Families on. Left out, it reads as on. */
  familiesOn?: boolean;
};

export type SetupDecision =
  | { kind: "redirect"; to: string }
  | { kind: "show"; step: SetupStep };

/**
 * - Families turned off by a site admin: the whole flow is closed, for
 *   everyone, back to the Family page (which says why).
 * - In no family and not allowed to create one: back to the Family page.
 * - In no family and allowed: only step 1 can be shown.
 * - Owner of a family: step 1 is behind them, so the flow resumes at step 2
 *   (or at the step asked for); Finance steps are skipped without Finance.
 * - Anyone else in a family did not create it, so the flow is not theirs.
 */
export function resolveSetupStep(
  facts: SetupFacts,
  requested: SetupStep | null,
): SetupDecision {
  const toFamily: SetupDecision = { kind: "redirect", to: FAMILY_PATH };

  if (facts.familiesOn === false) return toFamily;

  if (facts.role === null) {
    if (!facts.mayCreate) return toFamily;
    if (requested === null || requested === 1) return { kind: "show", step: 1 };
    return { kind: "redirect", to: setupStepHref(1) };
  }
  if (facts.role !== "owner") return toFamily;

  if (requested === null) return { kind: "show", step: 2 };
  if (requested === 1) return { kind: "redirect", to: setupStepHref(2) };
  if (!setupSteps(facts.hasFinance).includes(requested)) {
    return { kind: "redirect", to: setupStepHref(5) };
  }
  return { kind: "show", step: requested };
}

/** The step before and after `step` in this person's flow. */
export function neighbours(
  steps: SetupStep[],
  step: SetupStep,
): { prev: SetupStep | null; next: SetupStep | null } {
  const at = steps.indexOf(step);
  return {
    prev: at > 0 ? (steps[at - 1] ?? null) : null,
    next: at >= 0 ? (steps[at + 1] ?? null) : null,
  };
}

/** Whether the Overview offers "Set up your family": only to someone who may
 * create a family, has none, and hasn't dismissed the card. The Family page's
 * own card ignores dismissal. */
export function shouldOfferSetup(facts: {
  mayCreate: boolean;
  inFamily: boolean;
  dismissed: boolean;
}): boolean {
  return facts.mayCreate && !facts.inFamily && !facts.dismissed;
}
