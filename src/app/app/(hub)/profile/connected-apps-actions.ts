"use server";

import { and, desc, eq, isNull, max } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { type ActionResult, requireUser } from "@/lib/actions";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "@/lib/db/schema/auth";

export type { ActionResult };

export type ConnectedApp = {
  clientId: string;
  name: string;
  logoUri: string | null;
  scopes: string[];
  connectedAt: Date | null;
  /** The last time the app was issued an access token, on first connect or
   * on refresh. The closest thing to "last active" the provider records. */
  lastTokenAt: Date | null;
};

/** MCP clients (and any other OAuth client) the signed-in user has approved
 * on /consent, newest first. */
export async function listConnectedApps(): Promise<ConnectedApp[]> {
  const user = await requireUser();

  const lastTokens = db
    .select({
      clientId: oauthAccessToken.clientId,
      lastTokenAt: max(oauthAccessToken.createdAt).as("last_token_at"),
    })
    .from(oauthAccessToken)
    .where(eq(oauthAccessToken.userId, user.id))
    .groupBy(oauthAccessToken.clientId)
    .as("last_tokens");

  const rows = await db
    .select({
      clientId: oauthConsent.clientId,
      name: oauthClient.name,
      logoUri: oauthClient.icon,
      scopes: oauthConsent.scopes,
      connectedAt: oauthConsent.createdAt,
      lastTokenAt: lastTokens.lastTokenAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .leftJoin(lastTokens, eq(lastTokens.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, user.id))
    .orderBy(desc(oauthConsent.createdAt));

  return rows.map((row) => ({
    ...row,
    name: row.name ?? row.clientId,
    lastTokenAt: row.lastTokenAt ? new Date(row.lastTokenAt) : null,
  }));
}

/**
 * Withdraws the user's consent for a client and revokes its tokens, so the
 * next request has to go through login and /consent again.
 *
 * Access tokens are JWTs checked against the JWKS without a database lookup,
 * so one already issued keeps working until it expires (an hour at most).
 * Revoking the refresh tokens is what stops the app getting another.
 */
export async function disconnectApp(clientId: unknown): Promise<ActionResult> {
  const user = await requireUser();
  if (typeof clientId !== "string" || clientId.length === 0) {
    return { ok: false, error: "Unknown app." };
  }

  const now = new Date();
  const removed = await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(oauthConsent)
      .where(
        and(
          eq(oauthConsent.userId, user.id),
          eq(oauthConsent.clientId, clientId),
        ),
      )
      .returning({ id: oauthConsent.id });
    await tx
      .update(oauthRefreshToken)
      .set({ revoked: now })
      .where(
        and(
          eq(oauthRefreshToken.userId, user.id),
          eq(oauthRefreshToken.clientId, clientId),
          isNull(oauthRefreshToken.revoked),
        ),
      );
    await tx
      .update(oauthAccessToken)
      .set({ revoked: now })
      .where(
        and(
          eq(oauthAccessToken.userId, user.id),
          eq(oauthAccessToken.clientId, clientId),
          isNull(oauthAccessToken.revoked),
        ),
      );
    return deleted.length;
  });

  if (removed === 0) {
    return { ok: false, error: "That app isn't connected." };
  }

  await recordAudit({
    actorType: "user",
    actorId: user.id,
    userId: user.id,
    action: "profile.connected_app.disconnected",
    targetType: "oauth_client",
    targetId: clientId,
  });

  revalidatePath("/app/profile");
  return { ok: true };
}
