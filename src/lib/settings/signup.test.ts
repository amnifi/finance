import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIGNUP_SETTINGS,
  googleSignInConfigured,
  isSelfSignUpPath,
  parseSignupSettings,
} from "./signup";

describe("parseSignupSettings", () => {
  it("reads a missing row as closed", () => {
    expect(parseSignupSettings(undefined)).toEqual({ enabled: false });
    expect(DEFAULT_SIGNUP_SETTINGS.enabled).toBe(false);
  });

  it("keeps a stored boolean and ignores anything else", () => {
    expect(parseSignupSettings({ enabled: true })).toEqual({ enabled: true });
    expect(parseSignupSettings({ enabled: "yes" })).toEqual({
      enabled: false,
    });
  });
});

describe("isSelfSignUpPath", () => {
  it("matches the endpoints that create a user on a stranger's say-so", () => {
    expect(isSelfSignUpPath("/sign-up/email")).toBe(true);
    expect(isSelfSignUpPath("/callback/:id")).toBe(true);
    expect(isSelfSignUpPath("/callback/google")).toBe(true);
    expect(isSelfSignUpPath("/sign-in/social")).toBe(true);
  });

  it("leaves server-side creation alone", () => {
    expect(isSelfSignUpPath("/admin/create-user")).toBe(false);
    expect(isSelfSignUpPath(undefined)).toBe(false);
    expect(isSelfSignUpPath(null)).toBe(false);
  });
});

describe("googleSignInConfigured", () => {
  it("needs both the client id and secret", () => {
    expect(googleSignInConfigured({})).toBe(false);
    expect(googleSignInConfigured({ GOOGLE_CLIENT_ID: "id" })).toBe(false);
    expect(
      googleSignInConfigured({
        GOOGLE_CLIENT_ID: "id",
        GOOGLE_CLIENT_SECRET: "secret",
      }),
    ).toBe(true);
  });
});
