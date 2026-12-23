import { createHash, randomBytes } from "node:crypto";
import { type GoogleService, scopesForServices } from "./services";

/**
 * Raw OAuth2/OIDC calls against Google's endpoints. Plain `fetch`, matching
 * this codebase's low-dependency style — no `googleapis` package.
 */

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";

/**
 * Scopes are per-service and live in `services.ts`; this module only knows
 * how to ask for whatever set a caller hands it. Re-exported so the scope
 * table stays the single place a scope string is written down.
 */
export { GOOGLE_DRIVE_FILE_SCOPE } from "./services";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Falls back to the production redirect; set GOOGLE_REDIRECT_URI for local development. */
export function googleRedirectUri(): string {
  return (
    process.env.GOOGLE_REDIRECT_URI ??
    `${requiredEnv("BETTER_AUTH_URL").replace(/\/+$/, "")}/api/integrations/google/callback`
  );
}

function base64url(input: Buffer): string {
  return input
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function generateOAuthState(): string {
  return base64url(randomBytes(24));
}

/**
 * `include_granted_scopes` is what makes adding a service incremental: asking
 * for Gmail alone returns a grant that still carries the Drive scope this
 * account was connected with, instead of replacing it and breaking every
 * bill upload pointed at that connection.
 *
 * `prompt=consent` stays even though it re-shows the whole consent screen.
 * Google returns a refresh token only on a prompted grant, and this flow has
 * nowhere to fall back to without one — the previous token is replaced in the
 * same upsert, so no extra token is left counting against the per-client
 * limit.
 */
export function buildAuthorizationUrl(input: {
  state: string;
  codeChallenge: string;
  services: GoogleService[];
}): string {
  const params = new URLSearchParams({
    client_id: requiredEnv("GOOGLE_CLIENT_ID"),
    redirect_uri: googleRedirectUri(),
    response_type: "code",
    scope: scopesForServices(input.services),
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

export type GoogleTokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  token_type: string;
  id_token?: string;
};

export class GoogleOAuthError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "GoogleOAuthError";
  }
}

async function postForm(
  url: string,
  body: Record<string, string>,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  return { ok: response.ok, status: response.status, data };
}

export async function exchangeCodeForTokens(input: {
  code: string;
  codeVerifier: string;
}): Promise<GoogleTokenResponse> {
  const { ok, data } = await postForm(TOKEN_ENDPOINT, {
    client_id: requiredEnv("GOOGLE_CLIENT_ID"),
    client_secret: requiredEnv("GOOGLE_CLIENT_SECRET"),
    code: input.code,
    code_verifier: input.codeVerifier,
    grant_type: "authorization_code",
    redirect_uri: googleRedirectUri(),
  });
  if (!ok) {
    throw new GoogleOAuthError(
      typeof data.error_description === "string"
        ? data.error_description
        : "token exchange failed",
      typeof data.error === "string" ? data.error : undefined,
    );
  }
  return data as unknown as GoogleTokenResponse;
}

/**
 * Whether a token-endpoint failure means the stored refresh token can never
 * work again, so reconnecting the account is the only fix:
 *
 * - `invalid_grant`: revoked, or (Testing publishing status) expired after 7 days.
 * - `unauthorized_client`: issued to a different OAuth client than the one this
 *   server now presents — `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` changed
 *   since the account was connected. Google reports it as just "Unauthorized".
 */
export function isUnusableGrantError(
  error: unknown,
): error is GoogleOAuthError {
  return (
    error instanceof GoogleOAuthError &&
    (error.code === "invalid_grant" || error.code === "unauthorized_client")
  );
}

/** See `isUnusableGrantError` for the failures that need a reconnect. */
export async function refreshGoogleAccessToken(
  refreshToken: string,
  /**
   * Narrows the access token to a subset of what the refresh token was
   * granted (Google honours `scope` on refresh). Omitted, the token carries
   * every granted scope.
   */
  scope?: string,
): Promise<GoogleTokenResponse> {
  const { ok, data } = await postForm(TOKEN_ENDPOINT, {
    client_id: requiredEnv("GOOGLE_CLIENT_ID"),
    client_secret: requiredEnv("GOOGLE_CLIENT_SECRET"),
    refresh_token: refreshToken,
    grant_type: "refresh_token",
    ...(scope ? { scope } : {}),
  });
  if (!ok) {
    throw new GoogleOAuthError(
      typeof data.error_description === "string"
        ? data.error_description
        : "token refresh failed",
      typeof data.error === "string" ? data.error : undefined,
    );
  }
  return data as unknown as GoogleTokenResponse;
}

/** Google returns 200 even for an already-invalid token; only a transport/server failure is worth logging. */
export async function revokeGoogleToken(token: string): Promise<void> {
  const response = await fetch(REVOKE_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
  });
  if (!response.ok && response.status !== 400) {
    console.error(`[google] revoke failed with status ${response.status}`);
  }
}

export async function fetchGoogleUserInfo(
  accessToken: string,
): Promise<{ email: string }> {
  const response = await fetch(USERINFO_ENDPOINT, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new GoogleOAuthError(
      `userinfo request failed with status ${response.status}`,
    );
  }
  const data = (await response.json()) as { email?: unknown };
  if (typeof data.email !== "string") {
    throw new GoogleOAuthError("Google did not return an email address");
  }
  return { email: data.email };
}
