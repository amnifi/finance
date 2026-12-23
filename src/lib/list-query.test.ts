import { describe, expect, it } from "vitest";
import { clampPage, parseEnum, single } from "./list-query";

describe("single", () => {
  it("passes a plain string through unchanged", () => {
    expect(single("foo")).toBe("foo");
  });

  it("takes the first value of an array", () => {
    expect(single(["foo", "bar"])).toBe("foo");
  });

  it("returns undefined for a missing value", () => {
    expect(single(undefined)).toBeUndefined();
  });

  it("returns undefined for an empty array", () => {
    expect(single([])).toBeUndefined();
  });
});

describe("parseEnum", () => {
  const statuses = ["queued", "running", "done"] as const;

  it("accepts a value in the allowed set", () => {
    expect(parseEnum("running", statuses)).toBe("running");
  });

  it("drops an unknown value", () => {
    expect(parseEnum("bogus", statuses)).toBeUndefined();
  });

  it("drops a missing value", () => {
    expect(parseEnum(undefined, statuses)).toBeUndefined();
  });

  it("does not treat an empty string as valid unless explicitly allowed", () => {
    expect(parseEnum("", statuses)).toBeUndefined();
  });
});

describe("clampPage", () => {
  it("defaults to 1 when nothing is requested", () => {
    expect(clampPage(undefined, 5)).toBe(1);
  });

  it("keeps an in-range page", () => {
    expect(clampPage("3", 5)).toBe(3);
  });

  it("clamps a too-large page down to the last page", () => {
    expect(clampPage("99", 5)).toBe(5);
  });

  it("falls back to 1 for zero or negative input", () => {
    expect(clampPage("0", 5)).toBe(1);
    expect(clampPage("-3", 5)).toBe(1);
  });

  it("falls back to 1 for non-numeric input", () => {
    expect(clampPage("abc", 5)).toBe(1);
  });

  it("clamps to 1 when there is exactly one page", () => {
    expect(clampPage("4", 1)).toBe(1);
  });
});
