import { describe, expect, it } from "vitest";
import {
  ACCESS_LOST_ERROR,
  isNotableRun,
  isProblemRun,
  lastAdded,
  mailHealth,
  modeOf,
  ruleSaveSteps,
} from "./mail-rule-mode";

const run = (
  over: Partial<NonNullable<Parameters<typeof mailHealth>[2]>> = {},
) => ({
  mailboxEmail: "a@x.com",
  outcome: "ok",
  imported: 0,
  failed: 0,
  startedAt: "2026-12-24T12:00:00.000Z",
  error: null,
  ...over,
});

describe("modeOf", () => {
  it("reads the two stored flags as one choice", () => {
    expect(modeOf({ autoImport: false, autoConfirm: false })).toBe("off");
    expect(modeOf({ autoImport: true, autoConfirm: false })).toBe("review");
    expect(modeOf({ autoImport: true, autoConfirm: true })).toBe("auto");
  });

  it("is off when only confirming is set, since nothing is imported", () => {
    expect(modeOf({ autoImport: false, autoConfirm: true })).toBe("off");
  });
});

describe("ruleSaveSteps", () => {
  it("lowers the mode before saving new conditions", () => {
    expect(ruleSaveSteps(true, "auto", "review")).toEqual([
      "mode",
      "conditions",
    ]);
  });

  it("raises the mode only after saving new conditions", () => {
    expect(ruleSaveSteps(true, "off", "review")).toEqual([
      "conditions",
      "mode",
    ]);
  });

  it("skips whatever did not change", () => {
    expect(ruleSaveSteps(false, "off", "auto")).toEqual(["mode"]);
    expect(ruleSaveSteps(true, "auto", "auto")).toEqual(["conditions"]);
    expect(ruleSaveSteps(false, "off", "off")).toEqual([]);
  });
});

describe("mailHealth", () => {
  const ok = { email: "a@x.com", status: "active", lastCheckedAt: null };
  const broken = {
    email: "b@x.com",
    status: "needs_reauth",
    lastCheckedAt: null,
  };

  it("is working when an account and a rule are on and the last run was fine", () => {
    expect(mailHealth([ok], 1, run())).toEqual({
      state: "working",
      stopped: false,
    });
    expect(mailHealth([ok], 1, null).state).toBe("working");
  });

  it("is off with no rule on, even if an old run failed", () => {
    expect(mailHealth([ok], 0, run({ outcome: "failed" }))).toEqual({
      state: "off",
      stopped: false,
    });
  });

  it("needs attention when the last run stopped", () => {
    expect(mailHealth([ok], 1, run({ outcome: "partial" }))).toEqual({
      state: "attention",
      stopped: true,
    });
  });

  it("is over a failure once a later check got through", () => {
    const failed = run({ outcome: "failed", error: "Backend Error" });
    const before = { ...ok, lastCheckedAt: "2026-12-24T11:45:00.000Z" };
    const after = { ...ok, lastCheckedAt: "2026-12-24T12:15:00.000Z" };
    expect(mailHealth([before], 1, failed).stopped).toBe(true);
    expect(mailHealth([after], 1, failed).state).toBe("working");
    // Another account getting through says nothing about this one.
    expect(
      mailHealth([before, { ...after, email: "c@x.com" }], 1, failed).stopped,
    ).toBe(true);
  });

  it("is over lost access as soon as the account is reconnected", () => {
    const lost = run({ outcome: "failed", error: ACCESS_LOST_ERROR });
    expect(mailHealth([ok], 1, lost)).toEqual({
      state: "working",
      stopped: false,
    });
  });

  it("keeps a partial run, which records its check as it stops", () => {
    const checked = { ...ok, lastCheckedAt: "2026-12-24T12:00:05.000Z" };
    expect(mailHealth([checked], 1, run({ outcome: "partial" })).stopped).toBe(
      true,
    );
  });

  it("does not repeat a disconnected account as a stopped run", () => {
    expect(
      mailHealth(
        [ok, broken],
        1,
        run({ outcome: "failed", mailboxEmail: "b@x.com" }),
      ),
    ).toEqual({ state: "attention", stopped: false });
  });
});

describe("run filters", () => {
  it("hides checks that added nothing and had no problem", () => {
    expect(isNotableRun(run())).toBe(false);
    expect(isNotableRun(run({ imported: 1 }))).toBe(true);
    expect(isNotableRun(run({ failed: 1 }))).toBe(true);
    expect(isNotableRun(run({ outcome: "partial" }))).toBe(true);
  });

  it("counts a clean import as no problem", () => {
    expect(isProblemRun(run({ imported: 3 }))).toBe(false);
    expect(isProblemRun(run({ imported: 3, failed: 1 }))).toBe(true);
  });
});

describe("lastAdded", () => {
  it("finds the newest run in which the rule added something", () => {
    const runs = [
      { startedAt: "3", queries: [{ queryId: "r1", imported: 0 }] },
      { startedAt: "2", queries: [{ queryId: "r1", imported: 2 }] },
      { startedAt: "1", queries: [{ queryId: "r1", imported: 9 }] },
    ];
    expect(lastAdded("r1", runs)).toEqual({ count: 2, startedAt: "2" });
    expect(lastAdded("r2", runs)).toBeNull();
  });
});
