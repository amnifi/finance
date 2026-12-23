import { describe, expect, it } from "vitest";
import {
  choiceError,
  decideSharing,
  effectiveScope,
  isOrdinarySpending,
  NEEDS_CHOICE_MESSAGE,
  PERSONAL,
  parseScopeChoice,
  reclassifyEligibility,
  type ScopeChoice,
  type ScopeInput,
} from "./scope";

const spending = { type: "transaction", direction: "debit" } as const;
const family = "fam1";

function scope(over: Partial<ScopeInput> = {}) {
  return effectiveScope({
    accountDefault: null,
    familyDefault: "ask",
    familyId: family,
    row: spending,
    ...over,
  });
}

describe("isOrdinarySpending", () => {
  it("is money out to someone else, and nothing else", () => {
    expect(isOrdinarySpending(spending)).toBe(true);
    expect(
      isOrdinarySpending({ type: "transaction", direction: "credit" }),
    ).toBe(false);
    expect(isOrdinarySpending({ type: "transfer", direction: "debit" })).toBe(
      false,
    );
    expect(
      isOrdinarySpending({ type: "bill_settlement", direction: "debit" }),
    ).toBe(false);
  });
});

describe("effectiveScope", () => {
  it("is Personal for anything that is not ordinary spending, whatever else says", () => {
    for (const row of [
      { type: "transfer", direction: "debit" },
      { type: "bill_settlement", direction: "debit" },
      { type: "transaction", direction: "credit" },
    ] as const) {
      expect(
        scope({
          row,
          choice: "family",
          accountDefault: "family",
          familyDefault: "family",
        }),
      ).toEqual({ kind: "personal" });
    }
  });

  it("is Personal for someone in no family, whatever else says", () => {
    expect(
      scope({
        familyId: null,
        choice: "family",
        accountDefault: "family",
        familyDefault: "family",
      }),
    ).toEqual({ kind: "personal" });
    expect(scope({ familyId: null })).toEqual({ kind: "personal" });
  });

  it("lets an explicit choice win over the account and the preference", () => {
    expect(
      scope({
        choice: "family",
        accountDefault: "personal",
        familyDefault: "personal",
      }),
    ).toEqual({ kind: "family", familyId: family });
    expect(
      scope({
        choice: "personal",
        accountDefault: "family",
        familyDefault: "family",
      }),
    ).toEqual({ kind: "personal" });
  });

  it("uses the account's default before the preference", () => {
    expect(
      scope({ accountDefault: "family", familyDefault: "personal" }),
    ).toEqual({ kind: "family", familyId: family });
    expect(
      scope({ accountDefault: "personal", familyDefault: "family" }),
    ).toEqual({ kind: "personal" });
    expect(scope({ accountDefault: "family", familyDefault: "ask" })).toEqual({
      kind: "family",
      familyId: family,
    });
  });

  it("falls back to the preference when the account follows it", () => {
    expect(scope({ familyDefault: "family" })).toEqual({
      kind: "family",
      familyId: family,
    });
    expect(scope({ familyDefault: "personal" })).toEqual({ kind: "personal" });
    expect(scope({ familyDefault: "ask" })).toEqual({ kind: "needs_choice" });
  });

  it("treats an absent choice and a null choice alike", () => {
    expect(scope({ choice: null })).toEqual(scope({}));
  });
});

describe("choiceError", () => {
  it("refuses Family where it cannot be honoured, and nothing else", () => {
    expect(choiceError("family", spending, family)).toBeNull();
    expect(choiceError("personal", spending, null)).toBeNull();
    expect(choiceError(null, spending, null)).toBeNull();
    expect(choiceError("family", spending, null)).toMatch(/aren't in a family/);
    expect(
      choiceError("family", { type: "transfer", direction: "debit" }, family),
    ).toMatch(/Only spending/);
  });
});

describe("decideSharing", () => {
  const base = {
    accountDefault: null,
    familyDefault: "ask" as const,
    familyId: family,
    row: spending,
  };
  const confirmedFamily = {
    status: "confirmed" as const,
    scope: "family" as const,
    sharedFamilyId: "old-family",
  };

  it("asks when the rule has to and nothing was chosen", () => {
    expect(decideSharing(base)).toEqual({
      ok: false,
      error: NEEDS_CHOICE_MESSAGE,
    });
  });

  it("stores the family the owner is in now for a Family choice", () => {
    expect(decideSharing({ ...base, choice: "family" })).toEqual({
      ok: true,
      sharing: { scope: "family", sharedFamilyId: family },
    });
    expect(decideSharing({ ...base, choice: "personal" })).toEqual({
      ok: true,
      sharing: PERSONAL,
    });
  });

  it("keeps a confirmed row's scope and its family across an edit", () => {
    expect(decideSharing({ ...base, existing: confirmedFamily })).toEqual({
      ok: true,
      sharing: { scope: "family", sharedFamilyId: "old-family" },
    });
    expect(
      decideSharing({
        ...base,
        familyId: null,
        existing: confirmedFamily,
      }),
    ).toMatchObject({ ok: true, sharing: { sharedFamilyId: "old-family" } });
    expect(
      decideSharing({
        ...base,
        existing: {
          ...confirmedFamily,
          scope: "personal",
          sharedFamilyId: null,
        },
        familyDefault: "family",
      }),
    ).toEqual({ ok: true, sharing: PERSONAL });
  });

  it("rebinds a confirmed Family row only on an explicit Family choice", () => {
    expect(
      decideSharing({ ...base, existing: confirmedFamily, choice: "family" }),
    ).toEqual({
      ok: true,
      sharing: { scope: "family", sharedFamilyId: family },
    });
    expect(
      decideSharing({ ...base, existing: confirmedFamily, choice: "personal" }),
    ).toEqual({ ok: true, sharing: PERSONAL });
  });

  it("makes a confirmed row Personal once an edit stops it being spending", () => {
    expect(
      decideSharing({
        ...base,
        row: { type: "transfer", direction: "debit" },
        existing: confirmedFamily,
      }),
    ).toEqual({ ok: true, sharing: PERSONAL });
  });

  it("resolves a row coming back from review fresh", () => {
    for (const status of ["needs_review", "ignored"] as const) {
      expect(
        decideSharing({
          ...base,
          existing: { ...confirmedFamily, status },
          familyDefault: "personal",
        }),
      ).toEqual({ ok: true, sharing: PERSONAL });
      expect(
        decideSharing({ ...base, existing: { ...confirmedFamily, status } }),
      ).toMatchObject({ ok: false });
    }
  });

  it("refuses an explicit Family the rule cannot honour", () => {
    expect(
      decideSharing({ ...base, familyId: null, choice: "family" }),
    ).toMatchObject({ ok: false });
  });
});

describe("reclassifyEligibility", () => {
  const row = {
    type: "transaction" as const,
    direction: "debit" as const,
    status: "confirmed" as const,
    scope: "personal" as ScopeChoice,
    sharedFamilyId: null as string | null,
  };

  it("changes confirmed spending that is not already that scope", () => {
    expect(reclassifyEligibility(row, "family", family)).toBe("change");
    expect(
      reclassifyEligibility(
        { ...row, scope: "family", sharedFamilyId: family },
        "personal",
        family,
      ),
    ).toBe("change");
  });

  it("leaves a row already that scope alone", () => {
    expect(reclassifyEligibility(row, "personal", family)).toBe("already");
    expect(
      reclassifyEligibility(
        { ...row, scope: "family", sharedFamilyId: family },
        "family",
        family,
      ),
    ).toBe("already");
  });

  it("rebinds a row shared with an earlier family on an explicit re-mark", () => {
    expect(
      reclassifyEligibility(
        { ...row, scope: "family", sharedFamilyId: "old" },
        "family",
        family,
      ),
    ).toBe("change");
  });

  it("skips what is not confirmed or not spending", () => {
    expect(
      reclassifyEligibility(
        { ...row, status: "needs_review" },
        "family",
        family,
      ),
    ).toBe("not_confirmed");
    expect(
      reclassifyEligibility({ ...row, status: "ignored" }, "family", family),
    ).toBe("not_confirmed");
    expect(
      reclassifyEligibility({ ...row, type: "transfer" }, "family", family),
    ).toBe("not_spending");
    expect(
      reclassifyEligibility({ ...row, direction: "credit" }, "family", family),
    ).toBe("not_spending");
  });
});

describe("parseScopeChoice", () => {
  it("reads the two scopes and nothing else", () => {
    expect(parseScopeChoice("family")).toBe("family");
    expect(parseScopeChoice("personal")).toBe("personal");
    expect(parseScopeChoice("")).toBeNull();
    expect(parseScopeChoice("team")).toBeNull();
    expect(parseScopeChoice(undefined)).toBeNull();
  });
});
