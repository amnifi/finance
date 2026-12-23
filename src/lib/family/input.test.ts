import { describe, expect, it } from "vitest";
import { BAD_REQUEST, parseAssignableRole, parseId, parseText } from "./input";

describe("family action input", () => {
  it("accepts only non-empty, bounded string ids", () => {
    expect(parseId(" abc ")).toBe("abc");
    for (const bad of [
      "",
      "   ",
      null,
      undefined,
      5,
      {},
      ["a"],
      "x".repeat(129),
    ]) {
      expect(parseId(bad)).toBeNull();
    }
  });

  it("only lets admin or member be assigned, never owner or junk", () => {
    expect(parseAssignableRole("admin")).toBe("admin");
    expect(parseAssignableRole("member")).toBe("member");
    for (const bad of ["owner", "ADMIN", "", null, undefined, 1, {}]) {
      expect(parseAssignableRole(bad)).toBeNull();
    }
  });

  it("trims text and rejects non-strings and oversized strings", () => {
    expect(parseText("  Ann  ")).toBe("Ann");
    expect(parseText("")).toBe("");
    for (const bad of [null, undefined, 3, {}, ["a"], "x".repeat(400)]) {
      expect(parseText(bad)).toBeNull();
    }
  });

  it("has a failed result for malformed requests", () => {
    expect(BAD_REQUEST.ok).toBe(false);
  });
});
