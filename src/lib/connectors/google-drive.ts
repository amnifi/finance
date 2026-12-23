import { recordAudit } from "@/lib/audit";
import { decryptString, SecretboxDecryptError } from "@/lib/crypto/secretbox";
import type { GoogleConnection } from "@/lib/db/schema/google";
import {
  markGoogleConnectionNeedsReauth,
  markGoogleConnectionValidated,
} from "@/lib/google/connections";
import {
  GOOGLE_DRIVE_FILE_SCOPE,
  isUnusableGrantError,
  refreshGoogleAccessToken,
} from "@/lib/google/oauth";
import { createRedis, type Redis } from "@/lib/redis";

/**
 * Access tokens for a connected Google account, cached in Dragonfly. The
 * `google_drive` connector, the Drive quota on the connectors page and the
 * daily connection check all go through `getGoogleAccessToken`.
 */

const TOKEN_ENV_VAR = "GOOGLE_TOKEN_ENCRYPTION_KEY";
/** Below Google's ~3600s access token lifetime, so a cached token never outlives the real one. */
const MAX_CACHE_TTL_SECONDS = 3000;
const MIN_CACHE_TTL_SECONDS = 60;

export class GoogleNeedsReauthError extends Error {
  constructor(public readonly connectionId: string) {
    super(`google connection ${connectionId} needs reauthorization`);
    this.name = "GoogleNeedsReauthError";
  }
}

let redis: Redis | null = null;
function redisClient(): Redis {
  redis ??= createRedis("commands");
  return redis;
}

/**
 * Keyed by scope as well: a Drive-narrowed token and a full-scope one are
 * different credentials and must never be served in place of each other.
 */
function accessTokenCacheKey(connection: GoogleConnection): string {
  const kind = connectionUsesDrive(connection) ? "drive" : "full";
  return `google:access_token:${kind}:${connection.id}`;
}

/**
 * Every caller of `getGoogleAccessToken` talks to Drive (finance
 * attachments, the folder) or only validates the connection, so for a
 * connection with Drive enabled the token is narrowed to `drive.file`: even
 * if one leaked, it could not read Gmail or Calendar on a connection that
 * also granted them.
 */
function connectionUsesDrive(connection: GoogleConnection): boolean {
  return connection.servicesEnabled.includes("drive");
}

/**
 * Exchanges the stored refresh token for a short-lived access token, cached
 * in Dragonfly. When the grant is unusable (`isUnusableGrantError`: revoked,
 * expired, or issued to a different OAuth client) — the
 * connection is marked `needs_reauth` and audited so the connectors page
 * surfaces it, and its owner is emailed, before a bill upload fails.
 *
 * A stored refresh token that no longer decrypts — sealed under another
 * environment's `GOOGLE_TOKEN_ENCRYPTION_KEY`, say a database restored from
 * production into development — is treated the same way: the token is
 * unusable here, and reconnecting the account is the only fix.
 */
export async function getGoogleAccessToken(
  connection: GoogleConnection,
): Promise<string> {
  const cache = redisClient();
  const cacheKey = accessTokenCacheKey(connection);
  const cached = await cache.get(cacheKey);
  if (cached) return cached;

  let refreshToken: string;
  try {
    refreshToken = decryptString(
      connection.refreshTokenEncrypted,
      TOKEN_ENV_VAR,
    );
  } catch (error) {
    if (error instanceof SecretboxDecryptError) {
      await markNeedsReauth(
        connection,
        "stored refresh token could not be decrypted with this server's key",
      );
    }
    throw error;
  }

  try {
    const tokens = await refreshGoogleAccessToken(
      refreshToken,
      connectionUsesDrive(connection) ? GOOGLE_DRIVE_FILE_SCOPE : undefined,
    );
    const ttl = Math.max(
      MIN_CACHE_TTL_SECONDS,
      Math.min(MAX_CACHE_TTL_SECONDS, tokens.expires_in - 300),
    );
    await cache.set(cacheKey, tokens.access_token, "EX", ttl);
    await markGoogleConnectionValidated(connection.id);
    return tokens.access_token;
  } catch (error) {
    if (isUnusableGrantError(error)) {
      await markNeedsReauth(connection, error.message);
    }
    throw error;
  }
}

/** Marks connection `needs_reauth`, audits it, and throws GoogleNeedsReauthError. */
async function markNeedsReauth(
  connection: GoogleConnection,
  reason: string,
): Promise<never> {
  await markGoogleConnectionNeedsReauth(connection.id, reason);
  await recordAudit({
    actorType: "system",
    actorId: "google-drive",
    userId: connection.createdBy,
    action: "google.needs_reauth",
    targetType: "google_connection",
    targetId: connection.id,
    metadata: {
      email: connection.googleAccountEmail,
      error: reason,
    },
  });
  throw new GoogleNeedsReauthError(connection.id);
}
