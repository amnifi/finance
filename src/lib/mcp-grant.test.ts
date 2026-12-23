import { describe, expect, it } from "vitest";
import { grantStands } from "./mcp-grant";

describe("grantStands", () => {
  const issued = 1_700_000_000;
  it("refuses when the consent was withdrawn", () => {
    expect(grantStands(undefined, issued)).toBe(false);
  });
  it("accepts a token issued after the last password change", () => {
    const before = new Date((issued - 60) * 1000);
    expect(grantStands({ passwordChangedAt: before }, issued)).toBe(true);
  });
  it("refuses a token issued before a password reset", () => {
    const after = new Date((issued + 60) * 1000);
    expect(grantStands({ passwordChangedAt: after }, issued)).toBe(false);
  });
  it("accepts when no password is recorded", () => {
    expect(grantStands({ passwordChangedAt: null }, issued)).toBe(true);
  });
});
