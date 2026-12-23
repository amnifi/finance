import { describe, expect, it } from "vitest";
import {
  GOOGLE_DRIVE_FILE_SCOPE,
  GOOGLE_SERVICES,
  grantedServices,
  isServiceGranted,
  parseGoogleServices,
  scopesForServices,
} from "./services";

const GMAIL_SCOPE = GOOGLE_SERVICES.gmail.scopes[0];

describe("parseGoogleServices", () => {
  it("falls back to drive when the parameter is absent", () => {
    expect(parseGoogleServices(null)).toEqual(["drive"]);
  });

  it("parses a comma-separated list", () => {
    expect(parseGoogleServices("gmail,calendar")).toEqual([
      "gmail",
      "calendar",
    ]);
  });

  // The value reaches Google's consent screen, so a stale bookmark should
  // connect Drive rather than render an error page.
  it("drops unknown names, and falls back when nothing is left", () => {
    expect(parseGoogleServices("gmail,youtube")).toEqual(["gmail"]);
    expect(parseGoogleServices("youtube")).toEqual(["drive"]);
    expect(parseGoogleServices("")).toEqual(["drive"]);
  });

  it("deduplicates", () => {
    expect(parseGoogleServices("gmail,gmail")).toEqual(["gmail"]);
  });
});

describe("scopesForServices", () => {
  it("always includes the identity scopes", () => {
    expect(scopesForServices(["drive"]).split(" ")).toEqual([
      "openid",
      "email",
      GOOGLE_DRIVE_FILE_SCOPE,
    ]);
  });

  it("unions several services without repeating a shared scope", () => {
    const scopes = scopesForServices(["drive", "gmail"]).split(" ");
    expect(new Set(scopes).size).toBe(scopes.length);
    expect(scopes).toContain(GOOGLE_DRIVE_FILE_SCOPE);
    expect(scopes).toContain(GMAIL_SCOPE);
  });
});

describe("grantedServices", () => {
  it("reads services back out of a granted scope string", () => {
    expect(grantedServices(`openid email ${GOOGLE_DRIVE_FILE_SCOPE}`)).toEqual([
      "drive",
    ]);
    expect(
      grantedServices(`openid email ${GOOGLE_DRIVE_FILE_SCOPE} ${GMAIL_SCOPE}`),
    ).toEqual(["drive", "gmail"]);
  });

  it("ignores scopes that belong to no service", () => {
    expect(grantedServices("openid email")).toEqual([]);
  });

  // Google returns scopes space-separated, but a re-consent can round-trip
  // through URL decoding with padding.
  it("tolerates extra whitespace", () => {
    expect(grantedServices(`  openid   ${GOOGLE_DRIVE_FILE_SCOPE}  `)).toEqual([
      "drive",
    ]);
  });
});

describe("isServiceGranted", () => {
  it("is true only for a service whose every scope is present", () => {
    const scope = `openid email ${GOOGLE_DRIVE_FILE_SCOPE}`;
    expect(isServiceGranted(scope, "drive")).toBe(true);
    expect(isServiceGranted(scope, "gmail")).toBe(false);
  });

  // The whole point of include_granted_scopes: adding Gmail must come back
  // with Drive still attached, and the callback checks exactly this.
  it("stays true for the old service after an incremental grant", () => {
    const widened = `openid email ${GOOGLE_DRIVE_FILE_SCOPE} ${GMAIL_SCOPE}`;
    expect(isServiceGranted(widened, "drive")).toBe(true);
    expect(isServiceGranted(widened, "gmail")).toBe(true);
  });
});
