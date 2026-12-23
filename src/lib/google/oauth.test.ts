import { describe, expect, it } from "vitest";
import { GoogleOAuthError, isUnusableGrantError } from "./oauth";

describe("isUnusableGrantError", () => {
  it("treats a revoked or expired grant as needing a reconnect", () => {
    expect(
      isUnusableGrantError(
        new GoogleOAuthError(
          "Token has been expired or revoked.",
          "invalid_grant",
        ),
      ),
    ).toBe(true);
  });

  it("treats a token from another OAuth client as needing a reconnect", () => {
    // What Google returns once GOOGLE_CLIENT_ID changes under a stored token.
    expect(
      isUnusableGrantError(
        new GoogleOAuthError("Unauthorized", "unauthorized_client"),
      ),
    ).toBe(true);
  });

  it("leaves transient and unrelated failures alone", () => {
    expect(
      isUnusableGrantError(new GoogleOAuthError("token refresh failed")),
    ).toBe(false);
    expect(
      isUnusableGrantError(
        new GoogleOAuthError("Backend Error", "internal_failure"),
      ),
    ).toBe(false);
    expect(isUnusableGrantError(new Error("Unauthorized"))).toBe(false);
  });
});
