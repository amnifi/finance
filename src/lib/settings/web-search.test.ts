import { describe, expect, it } from "vitest";
import {
  normalizeSearxngUrl,
  parseWebSearchEnv,
  parseWebSearchSettings,
  webSearchStatus,
} from "./web-search";

const OAUTH = {
  SEARXNG_URL: "https://search.example.com/search",
  SEARXNG_TOKEN_URL: "https://sso.example.com/oauth/v2/token",
  SEARXNG_CLIENT_ID: "searxng-api",
  SEARXNG_CLIENT_SECRET: "s3cret",
  SEARXNG_SCOPE: "openid",
};

describe("web search settings", () => {
  it("reads a missing row as on", () => {
    expect(parseWebSearchSettings(undefined)).toEqual({ enabled: true });
    expect(parseWebSearchSettings({ enabled: false })).toEqual({
      enabled: false,
    });
  });

  it("takes the root or the /search endpoint", () => {
    expect(normalizeSearxngUrl("http://searxng-internal:8080/search")).toBe(
      "http://searxng-internal:8080",
    );
    expect(normalizeSearxngUrl("https://search.example.com/")).toBe(
      "https://search.example.com",
    );
    expect(normalizeSearxngUrl("ftp://search.example.com")).toBeNull();
    expect(normalizeSearxngUrl("https://u:p@search.example.com")).toBeNull();
  });
});

describe("parseWebSearchEnv", () => {
  it("is off without SEARXNG_URL", () => {
    expect(parseWebSearchEnv({})).toEqual({ problem: "missing" });
    expect(parseWebSearchEnv({ SEARXNG_URL: "  " })).toEqual({
      problem: "missing",
    });
  });

  it("needs no credentials on a private network", () => {
    expect(
      parseWebSearchEnv({ SEARXNG_URL: "http://searxng-internal:8080" }),
    ).toEqual({
      target: { baseUrl: "http://searxng-internal:8080", oauth: null },
    });
  });

  it("reads the client-credentials grant", () => {
    expect(parseWebSearchEnv(OAUTH)).toEqual({
      target: {
        baseUrl: "https://search.example.com",
        oauth: {
          tokenUrl: OAUTH.SEARXNG_TOKEN_URL,
          clientId: "searxng-api",
          clientSecret: "s3cret",
          scope: "openid",
        },
      },
    });
  });

  it("refuses half an OAuth setup and bad URLs", () => {
    expect(
      parseWebSearchEnv({ ...OAUTH, SEARXNG_CLIENT_SECRET: undefined }),
    ).toEqual({ problem: "partial_oauth" });
    expect(parseWebSearchEnv({ ...OAUTH, SEARXNG_TOKEN_URL: "nope" })).toEqual({
      problem: "bad_token_url",
    });
    expect(parseWebSearchEnv({ SEARXNG_URL: "nope" })).toEqual({
      problem: "bad_url",
    });
  });

  it("never shows the secret on the status", () => {
    const status = webSearchStatus({ enabled: true }, OAUTH);
    expect(JSON.stringify(status)).not.toContain("s3cret");
    expect(status.problem).toBeNull();
    expect(webSearchStatus({ enabled: true }, {}).problem).toMatch(
      /SEARXNG_URL/,
    );
  });
});
