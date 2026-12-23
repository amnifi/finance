import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  account,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
} from "@/lib/db/schema/auth";

/**
 * Revokes every OAuth refresh and access token a user holds, for when their
 * password changes. Better Auth revokes sessions on a reset but deliberately
 * keeps `offline_access` refresh tokens, which would otherwise go on minting
 * fresh MCP access tokens (with a later `iat`, so `grantStands` passes them)
 * for whoever stole one. Consent rows are kept: the person reconnects with
 * one approval and no re-registration.
 */
export async function revokeUserOAuthTokens(userId: string): Promise<void> {
  const now = new Date();
  await db
    .update(oauthRefreshToken)
    .set({ revoked: now })
    .where(
      and(
        eq(oauthRefreshToken.userId, userId),
        isNull(oauthRefreshToken.revoked),
      ),
    );
  await db
    .update(oauthAccessToken)
    .set({ revoked: now })
    .where(
      and(
        eq(oauthAccessToken.userId, userId),
        isNull(oauthAccessToken.revoked),
      ),
    );
}

/**
 * Whether an MCP access token still stands for the person who approved it.
 * The JWT is valid until it expires whatever happens after it is signed, so
 * each request checks two things the signature cannot:
 *
 * - the consent row still exists: "Disconnect" on the profile page deletes it;
 * - the password was not changed after the token was issued: resetting a
 *   password is how someone locks out a token they no longer trust. The
 *   credential account's `updatedAt` moves on every password change.
 *
 * One query, on oauth_consent's (user_id) index and account's (user_id) index.
 */
export async function mcpGrantIsCurrent(claims: {
  sub?: string;
  azp?: unknown;
  client_id?: unknown;
  iat?: number;
}): Promise<boolean> {
  const clientId = String(claims.azp ?? claims.client_id ?? "");
  if (!claims.sub || !clientId) return false;
  const [row] = await db
    .select({ passwordChangedAt: account.updatedAt })
    .from(oauthConsent)
    .leftJoin(
      account,
      and(
        eq(account.userId, oauthConsent.userId),
        eq(account.providerId, "credential"),
      ),
    )
    .where(
      and(
        eq(oauthConsent.userId, claims.sub),
        eq(oauthConsent.clientId, clientId),
      ),
    )
    .limit(1);
  return grantStands(row, claims.iat);
}

/** The decision, apart from the query: `row` is undefined when no consent exists. */
export function grantStands(
  row: { passwordChangedAt: Date | null } | undefined,
  issuedAt: number | undefined,
): boolean {
  if (!row) return false;
  if (row.passwordChangedAt && issuedAt !== undefined) {
    // iat is whole seconds; a change in the same second as issue is the
    // sign-in that created the token, not a later reset.
    if (Math.floor(row.passwordChangedAt.getTime() / 1000) > issuedAt) {
      return false;
    }
  }
  return true;
}
