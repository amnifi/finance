import { normalizeBaseUrl } from "./ai";

/**
 * Web search for the assistant, through SearXNG. Where it is and how to sign
 * in come from the environment, so dev and production each point at their
 * own instance without sharing a database row:
 *
 * - `SEARXNG_URL`: the instance's root or its `/search` endpoint. Unset, web
 *   search is off.
 * - `SEARXNG_TOKEN_URL`, `SEARXNG_CLIENT_ID`, `SEARXNG_CLIENT_SECRET` and
 *   optionally `SEARXNG_SCOPE`: for an instance behind an OAuth proxy
 *   (Zitadel, Keycloak, …). The app trades them for a bearer token with a
 *   client-credentials grant. Leave all unset for one on a private network.
 *
 * A site admin can still switch it off without a redeploy; that switch is
 * the only thing stored (`parseWebSearchSettings`), and a missing row reads
 * as on.
 */

export const WEB_SEARCH_SETTINGS_KEY = "ai.web_search";

/** The assistant's tool name; the chat page labels its calls by it. */
export const WEB_SEARCH_TOOL = "web_search";

export type WebSearchSettings = { enabled: boolean };

export const DEFAULT_WEB_SEARCH_SETTINGS: WebSearchSettings = {
  enabled: true,
};

export function parseWebSearchSettings(value: unknown): WebSearchSettings {
  const raw = (value ?? {}) as { enabled?: unknown };
  return {
    enabled:
      typeof raw.enabled === "boolean"
        ? raw.enabled
        : DEFAULT_WEB_SEARCH_SETTINGS.enabled,
  };
}

/** SearXNG, ready to call: its root and, behind OAuth, the grant. */
export type WebSearchTarget = {
  baseUrl: string;
  oauth: {
    tokenUrl: string;
    clientId: string;
    clientSecret: string;
    scope: string | null;
  } | null;
};

/**
 * The SearXNG root an admin means, whether they gave the root or its
 * `/search` endpoint: `http://searxng:8080/search` and `http://searxng:8080`
 * both read as the latter.
 */
export function normalizeSearxngUrl(value: unknown): string | null {
  const url = normalizeBaseUrl(value);
  return url ? url.replace(/\/search$/, "") : null;
}

export type WebSearchEnvProblem =
  | "missing"
  | "bad_url"
  | "bad_token_url"
  | "partial_oauth";

/** What the environment says, or why it can't be used. */
export function parseWebSearchEnv(
  env: Record<string, string | undefined>,
): { target: WebSearchTarget } | { problem: WebSearchEnvProblem } {
  const value = (key: string) => env[key]?.trim() || null;
  const url = value("SEARXNG_URL");
  if (!url) return { problem: "missing" };
  const baseUrl = normalizeSearxngUrl(url);
  if (!baseUrl) return { problem: "bad_url" };

  const tokenUrlRaw = value("SEARXNG_TOKEN_URL");
  const clientId = value("SEARXNG_CLIENT_ID");
  const clientSecret = value("SEARXNG_CLIENT_SECRET");
  if (!tokenUrlRaw && !clientId && !clientSecret) {
    return { target: { baseUrl, oauth: null } };
  }
  if (!tokenUrlRaw || !clientId || !clientSecret) {
    return { problem: "partial_oauth" };
  }
  const tokenUrl = normalizeBaseUrl(tokenUrlRaw);
  if (!tokenUrl) return { problem: "bad_token_url" };
  return {
    target: {
      baseUrl,
      oauth: {
        tokenUrl,
        clientId,
        clientSecret,
        scope: value("SEARXNG_SCOPE"),
      },
    },
  };
}

export const WEB_SEARCH_ENV_PROBLEMS: Record<WebSearchEnvProblem, string> = {
  missing: "SEARXNG_URL is not set.",
  bad_url: "SEARXNG_URL is not an http(s) URL without credentials or a query.",
  bad_token_url: "SEARXNG_TOKEN_URL is not an http(s) URL.",
  partial_oauth:
    "Set all of SEARXNG_TOKEN_URL, SEARXNG_CLIENT_ID and SEARXNG_CLIENT_SECRET, or none of them.",
};

/** What the admin page shows: where searches go, never the secret. */
export type WebSearchStatus = {
  enabled: boolean;
  baseUrl: string | null;
  tokenUrl: string | null;
  clientId: string | null;
  /** Why the environment can't be used, or null when it can. */
  problem: string | null;
};

export function webSearchStatus(
  settings: WebSearchSettings,
  env: Record<string, string | undefined>,
): WebSearchStatus {
  const read = parseWebSearchEnv(env);
  if ("problem" in read) {
    return {
      enabled: settings.enabled,
      baseUrl: null,
      tokenUrl: null,
      clientId: null,
      problem: WEB_SEARCH_ENV_PROBLEMS[read.problem],
    };
  }
  return {
    enabled: settings.enabled,
    baseUrl: read.target.baseUrl,
    tokenUrl: read.target.oauth?.tokenUrl ?? null,
    clientId: read.target.oauth?.clientId ?? null,
    problem: null,
  };
}
