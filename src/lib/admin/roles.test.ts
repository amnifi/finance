import { describe, expect, it } from "vitest";
import { isSiteAdmin } from "./roles";

describe("isSiteAdmin", () => {
  it("accepts the plain admin role", () => {
    expect(isSiteAdmin("admin")).toBe(true);
  });

  it("accepts admin inside a comma-separated list", () => {
    expect(isSiteAdmin("user,admin")).toBe(true);
    expect(isSiteAdmin("admin, user")).toBe(true);
  });

  it("ignores case", () => {
    expect(isSiteAdmin("Admin")).toBe(true);
  });

  it("rejects a non-admin role", () => {
    expect(isSiteAdmin("user")).toBe(false);
  });

  it("does not match a role that merely contains 'admin'", () => {
    expect(isSiteAdmin("administrator")).toBe(false);
    expect(isSiteAdmin("sub-admin")).toBe(false);
  });

  it("treats a missing role as not an admin", () => {
    expect(isSiteAdmin(null)).toBe(false);
    expect(isSiteAdmin(undefined)).toBe(false);
    expect(isSiteAdmin("")).toBe(false);
  });
});
