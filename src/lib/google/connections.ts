import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { type ConnectorConfig, connectors } from "@/lib/db/schema/connectors";
import {
  type GoogleConnection,
  googleConnections,
} from "@/lib/db/schema/google";
import type { GoogleService } from "@/lib/google/services";
import { newConnectorId, newGoogleConnectionId } from "@/lib/ids";

/** Every connection on the install — they are site-wide, not per-account. */
export async function listGoogleConnections(): Promise<GoogleConnection[]> {
  return db
    .select()
    .from(googleConnections)
    .orderBy(googleConnections.createdAt);
}

/**
 * Connections are site-wide, so there is no owner to scope a lookup by —
 * callers that must not reach one gate on the site-admin role instead. Kept
 * as a distinct name from `getGoogleConnectionById` so its former
 * access-checking callers fail to compile rather than silently widening.
 */
export async function getGoogleConnection(
  connectionId: string,
): Promise<GoogleConnection | null> {
  return getGoogleConnectionById(connectionId);
}

/** For internal callers (worker, connector refresh) that already trust the id. */
export async function getGoogleConnectionById(
  connectionId: string,
): Promise<GoogleConnection | null> {
  const [row] = await db
    .select()
    .from(googleConnections)
    .where(eq(googleConnections.id, connectionId))
    .limit(1);
  return row ?? null;
}

export async function findGoogleConnectionByEmail(
  email: string,
): Promise<GoogleConnection | null> {
  const [row] = await db
    .select()
    .from(googleConnections)
    .where(eq(googleConnections.googleAccountEmail, email))
    .limit(1);
  return row ?? null;
}

export async function listActiveGoogleConnections(): Promise<
  GoogleConnection[]
> {
  return db
    .select()
    .from(googleConnections)
    .where(eq(googleConnections.status, "active"));
}

export async function hasNeedsReauthConnection(): Promise<boolean> {
  const rows = await db
    .select({ id: googleConnections.id })
    .from(googleConnections)
    .where(eq(googleConnections.status, "needs_reauth"))
    .limit(1);
  return rows.length > 0;
}

/**
 * Upserts by email: reconnecting the same Google account replaces the stored
 * refresh token and reuses the existing Drive folder instead of adding a
 * second connection row — see the plan's per-client token limit risk.
 *
 * Adding a service goes through here too, since Google issues a whole new
 * grant for it. The caller passes the union of what was already enabled and
 * what was just authorized; `scope` comes straight from Google and, because
 * the authorization requested `include_granted_scopes`, already carries the
 * services this account had before.
 */
export async function upsertGoogleConnection(input: {
  createdBy: string;
  googleAccountEmail: string;
  refreshTokenEncrypted: string;
  scope: string;
  servicesEnabled: GoogleService[];
  driveFolderId: string | null;
}): Promise<GoogleConnection> {
  const [row] = await db
    .insert(googleConnections)
    .values({
      id: newGoogleConnectionId(),
      createdBy: input.createdBy,
      googleAccountEmail: input.googleAccountEmail,
      refreshTokenEncrypted: input.refreshTokenEncrypted,
      scope: input.scope,
      servicesEnabled: input.servicesEnabled,
      driveFolderId: input.driveFolderId,
      status: "active",
      lastError: null,
      lastValidatedAt: /* @__PURE__ */ new Date(),
    })
    .onConflictDoUpdate({
      target: googleConnections.googleAccountEmail,
      set: {
        createdBy: input.createdBy,
        refreshTokenEncrypted: input.refreshTokenEncrypted,
        scope: input.scope,
        servicesEnabled: input.servicesEnabled,
        driveFolderId: input.driveFolderId,
        status: "active",
        lastError: null,
        lastValidatedAt: /* @__PURE__ */ new Date(),
      },
    })
    .returning();
  return row;
}

/**
 * Turns services on or off without touching the grant. Enabling is only
 * legitimate for a service already covered by `scope` — anything else needs
 * a trip through Google's consent screen, which is `upsertGoogleConnection`'s
 * job. Disabling never narrows `scope`, because Google offers no way to.
 */
export async function setGoogleConnectionServices(
  connectionId: string,
  services: GoogleService[],
): Promise<void> {
  await db
    .update(googleConnections)
    .set({ servicesEnabled: services })
    .where(eq(googleConnections.id, connectionId));
}

/**
 * Set when Drive is enabled on an account that was connected without it —
 * the folder is created then, not at connect time. Never cleared: disabling
 * Drive leaves the folder and its archives alone in the account.
 */
export async function setGoogleConnectionDriveFolder(
  connectionId: string,
  driveFolderId: string,
): Promise<void> {
  await db
    .update(googleConnections)
    .set({ driveFolderId })
    .where(eq(googleConnections.id, connectionId));
}

export async function markGoogleConnectionValidated(connectionId: string) {
  await db
    .update(googleConnections)
    .set({
      status: "active",
      lastError: null,
      lastValidatedAt: /* @__PURE__ */ new Date(),
    })
    .where(eq(googleConnections.id, connectionId));
}

export async function markGoogleConnectionNeedsReauth(
  connectionId: string,
  error: string,
) {
  await db
    .update(googleConnections)
    .set({ status: "needs_reauth", lastError: error })
    .where(eq(googleConnections.id, connectionId));
}

export async function deleteGoogleConnection(
  connectionId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(googleConnections)
    .where(eq(googleConnections.id, connectionId))
    .returning({ id: googleConnections.id });
  return deleted.length > 0;
}

/**
 * One `google_drive` connector per connection: a connection has exactly one
 * folder, so there is nothing to configure beyond connecting the account.
 * Idempotent: a reconnect finds the existing row instead of duplicating it.
 */
export async function upsertGoogleDriveConnector(input: {
  createdBy: string;
  connectionId: string;
  name: string;
}): Promise<string> {
  const [existing] = await db
    .select({ id: connectors.id })
    .from(connectors)
    .where(
      and(
        eq(connectors.type, "google_drive"),
        sql`${connectors.config}->>'connectionId' = ${input.connectionId}`,
      ),
    )
    .limit(1);
  if (existing) return existing.id;

  const id = newConnectorId();
  await db.insert(connectors).values({
    id,
    scope: "global",
    userId: null,
    createdBy: input.createdBy,
    type: "google_drive",
    name: input.name,
    config: { connectionId: input.connectionId } satisfies ConnectorConfig,
  });
  return id;
}

/** Run when the account is disconnected or Drive is switched off on it. */
export async function deleteGoogleDriveConnectorsForConnection(
  connectionId: string,
) {
  await db
    .delete(connectors)
    .where(
      and(
        eq(connectors.type, "google_drive"),
        sql`${connectors.config}->>'connectionId' = ${connectionId}`,
      ),
    );
}
