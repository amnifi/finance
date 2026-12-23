import { describe, expect, it } from "vitest";
import { initials } from "./initials";

describe("initials", () => {
  it("takes the first letter of the first and last name", () => {
    expect(initials("Jane Doe", "jane@example.com")).toBe("JD");
  });

  it("uses the first two letters of a single-word name", () => {
    expect(initials("Cher", "cher@example.com")).toBe("CH");
  });

  it("uses the first and last of a multi-word name, ignoring the middle", () => {
    expect(initials("Mary Jane Watson", "mj@example.com")).toBe("MW");
  });

  it("collapses repeated whitespace between name parts", () => {
    expect(initials("Jane   Doe", "jane@example.com")).toBe("JD");
  });

  it("falls back to the email when the name is empty", () => {
    expect(initials("", "jane@example.com")).toBe("JA");
  });

  it("falls back to the email when the name is only whitespace", () => {
    expect(initials("   ", "jane@example.com")).toBe("JA");
  });

  it("always returns uppercase letters", () => {
    expect(initials("jane doe", "jane@example.com")).toBe("JD");
  });
});
