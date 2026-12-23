import { describe, expect, it } from "vitest";
import {
  neighbours,
  parseSetupStep,
  resolveSetupStep,
  type SetupFacts,
  setupStepHref,
  setupSteps,
  shouldOfferSetup,
} from "./setup-steps";

const alone: SetupFacts = { role: null, mayCreate: true, hasFinance: true };
const owner: SetupFacts = { role: "owner", mayCreate: true, hasFinance: true };

describe("parseSetupStep", () => {
  it("accepts 1 to 5 and nothing else", () => {
    expect(parseSetupStep("1")).toBe(1);
    expect(parseSetupStep("5")).toBe(5);
    for (const bad of ["0", "6", "2.5", "", "x", undefined, ["2", "3"], null]) {
      expect(parseSetupStep(bad)).toBeNull();
    }
  });
});

describe("setupSteps", () => {
  it("skips the Finance steps without the Finance app", () => {
    expect(setupSteps(true)).toEqual([1, 2, 3, 4, 5]);
    expect(setupSteps(false)).toEqual([1, 2, 5]);
  });

  it("finds the steps either side", () => {
    expect(neighbours([1, 2, 5], 2)).toEqual({ prev: 1, next: 5 });
    expect(neighbours([1, 2, 5], 1)).toEqual({ prev: null, next: 2 });
    expect(neighbours([1, 2, 5], 5)).toEqual({ prev: 2, next: null });
  });

  it("links step 1 to the bare path and the rest by number", () => {
    expect(setupStepHref(1)).toBe("/app/organization/setup");
    expect(setupStepHref(3)).toBe("/app/organization/setup?step=3");
  });
});

describe("resolveSetupStep", () => {
  it("sends someone who may not create a family back to the Family page", () => {
    for (const step of [null, 1, 3] as const) {
      expect(resolveSetupStep({ ...alone, mayCreate: false }, step)).toEqual({
        kind: "redirect",
        to: "/app/organization",
      });
    }
  });

  it("shows only step 1 to someone in no family", () => {
    expect(resolveSetupStep(alone, null)).toEqual({ kind: "show", step: 1 });
    expect(resolveSetupStep(alone, 1)).toEqual({ kind: "show", step: 1 });
    for (const step of [2, 3, 4, 5] as const) {
      expect(resolveSetupStep(alone, step)).toEqual({
        kind: "redirect",
        to: "/app/organization/setup",
      });
    }
  });

  it("resumes an owner at step 2 once the family exists", () => {
    expect(resolveSetupStep(owner, null)).toEqual({ kind: "show", step: 2 });
    expect(resolveSetupStep(owner, 1)).toEqual({
      kind: "redirect",
      to: "/app/organization/setup?step=2",
    });
  });

  it("shows any later step the owner asks for", () => {
    for (const step of [2, 3, 4, 5] as const) {
      expect(resolveSetupStep(owner, step)).toEqual({ kind: "show", step });
    }
  });

  it("jumps an owner without Finance past the Finance steps", () => {
    const noFinance = { ...owner, hasFinance: false };
    for (const step of [3, 4] as const) {
      expect(resolveSetupStep(noFinance, step)).toEqual({
        kind: "redirect",
        to: "/app/organization/setup?step=5",
      });
    }
    expect(resolveSetupStep(noFinance, 5)).toEqual({ kind: "show", step: 5 });
  });

  it("keeps an owner whose permission was withdrawn in the flow", () => {
    expect(resolveSetupStep({ ...owner, mayCreate: false }, 2)).toEqual({
      kind: "show",
      step: 2,
    });
  });

  it("is not for people who joined someone else's family", () => {
    for (const role of ["admin", "member"] as const) {
      expect(resolveSetupStep({ ...owner, role }, 2)).toEqual({
        kind: "redirect",
        to: "/app/organization",
      });
    }
  });
});

describe("shouldOfferSetup", () => {
  it("offers the card only to an allowed, family-less person who hasn't dismissed it", () => {
    const base = { mayCreate: true, inFamily: false, dismissed: false };
    expect(shouldOfferSetup(base)).toBe(true);
    expect(shouldOfferSetup({ ...base, mayCreate: false })).toBe(false);
    expect(shouldOfferSetup({ ...base, inFamily: true })).toBe(false);
    expect(shouldOfferSetup({ ...base, dismissed: true })).toBe(false);
  });
});
