"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { ADMIN_DENIED_ERROR, requireSiteAdmin } from "@/lib/admin/guard";
import { recordAudit } from "@/lib/audit";
import { getGoogleAccessToken } from "@/lib/connectors/google-drive";
import {
  connectorRemovalBlocker,
  googleDriveConnectorIds,
} from "@/lib/connectors/in-use";
import { decryptString } from "@/lib/crypto/secretbox";
import {
  deleteGoogleConnection,
  deleteGoogleDriveConnectorsForConnection,
  getGoogleConnection,
  setGoogleConnectionDriveFolder,
  setGoogleConnectionServices,
  upsertGoogleDriveConnector,
} from "@/lib/google/connections";
import { createDriveFolder } from "@/lib/google/drive";
import { revokeGoogleToken } from "@/lib/google/oauth";
import {
  GOOGLE_SERVICES,
  type GoogleService,
  isServiceGranted,
} from "@/lib/google/services";

const TOKEN_ENV_VAR = "GOOGLE_TOKEN_ENCRYPTION_KEY";

/**
 * Revokes at Google, removes the connection and its one connector row.
 * Refused while that connector is a bill destination or holds the only copy
 * of a saved bill.
 */
export async function disconnectGoogleConnection(
  connectionId: string,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("google.disconnect");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const connection = await getGoogleConnection(connectionId);
  if (!connection) {
    return { ok: false, error: "That connection no longer exists." };
  }

  const blocker = await connectorRemovalBlocker(
    await googleDriveConnectorIds(connectionId),
  );
  if (blocker) return { ok: false, error: blocker };

  const refreshToken = decryptString(
    connection.refreshTokenEncrypted,
    TOKEN_ENV_VAR,
  );
  await revokeGoogleToken(refreshToken);

  await deleteGoogleDriveConnectorsForConnection(connectionId);
  await deleteGoogleConnection(connectionId);

  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "google.disconnected",
    targetType: "google_connection",
    targetId: connectionId,
    metadata: { email: connection.googleAccountEmail },
  });

  revalidatePath("/app/admin/connectors");
  return { ok: true };
}

/**
 * Turns one service on or off for a connected account.
 *
 * Only ever an app-side switch. Google has no per-scope revoke — revoking
 * drops the whole grant, and an incremental authorization only widens one —
 * so "off" means this install stops using the service, not that the account
 * stopped granting it. The UI says so, and points at Google's own
 * permissions page for removing the grant itself.
 *
 * Enabling is refused unless the scope is already granted: acquiring one
 * needs Google's consent screen, which is `/api/integrations/google/connect`,
 * not a server action.
 */
export async function setGoogleServiceEnabled(
  connectionId: string,
  service: GoogleService,
  enabled: boolean,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin(
    enabled ? "google.service.enable" : "google.service.disable",
  );
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const connection = await getGoogleConnection(connectionId);
  if (!connection) {
    return { ok: false, error: "That connection no longer exists." };
  }

  const current = new Set(connection.servicesEnabled);
  if (current.has(service) === enabled) return { ok: true };

  if (enabled) {
    if (!isServiceGranted(connection.scope, service)) {
      return {
        ok: false,
        error: `${GOOGLE_SERVICES[service].label} has not been authorized on this account. Connect it again to grant access.`,
      };
    }
    current.add(service);
  } else {
    current.delete(service);
  }

  // Drive carries two pieces of state beyond the flag: the app's folder,
  // created here when the account was first connected without Drive, and the
  // `google_drive` connector row bill uploads are written through.
  if (service === "drive") {
    if (enabled) {
      let folderId = connection.driveFolderId;
      if (!folderId) {
        try {
          const accessToken = await getGoogleAccessToken(connection);
          folderId = await createDriveFolder(accessToken);
        } catch (error) {
          console.error("[google] folder creation failed", error);
          return {
            ok: false,
            error: "Could not create the Finance Bills folder in Drive.",
          };
        }
        await setGoogleConnectionDriveFolder(connectionId, folderId);
      }
      await upsertGoogleDriveConnector({
        createdBy: admin.id,
        connectionId,
        name: `Google Drive (${connection.googleAccountEmail})`,
      });
    } else {
      const blocker = await connectorRemovalBlocker(
        await googleDriveConnectorIds(connectionId),
      );
      if (blocker) return { ok: false, error: blocker };
      await deleteGoogleDriveConnectorsForConnection(connectionId);
    }
  }

  await setGoogleConnectionServices(connectionId, [...current]);

  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: enabled ? "google.service.enabled" : "google.service.disabled",
    targetType: "google_connection",
    targetId: connectionId,
    metadata: { email: connection.googleAccountEmail, service },
  });

  revalidatePath("/app/admin/connectors");
  return { ok: true };
}
