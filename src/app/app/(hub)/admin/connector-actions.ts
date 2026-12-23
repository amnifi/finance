"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { ADMIN_DENIED_ERROR, requireSiteAdmin } from "@/lib/admin/guard";
import { recordAudit } from "@/lib/audit";
import { connectorRemovalBlocker } from "@/lib/connectors/in-use";
import { encryptS3Credentials, testS3Connection } from "@/lib/connectors/s3";
import { db } from "@/lib/db";
import {
  type ConnectorConfig,
  connectors,
  type S3ConnectorConfig,
} from "@/lib/db/schema/connectors";
import { newConnectorId } from "@/lib/ids";

/**
 * Global connectors — the cloud storage finance bills are written to. They
 * belong to the install rather than to an account, so every action here is
 * site-admin only.
 */

const CONNECTORS_PATH = "/app/admin/connectors";

/** The connectors page and the settings page that picks bill destinations. */
function revalidateConnectors() {
  revalidatePath(CONNECTORS_PATH);
  revalidatePath("/app/admin/settings");
}

type S3FormFields = {
  endpoint: string | undefined;
  region: string;
  bucket: string;
  prefix: string | undefined;
  accessKeyId: string;
  secretAccessKey: string;
};

function readS3Form(
  formData: FormData,
): { ok: true; fields: S3FormFields } | { ok: false; error: string } {
  const endpoint = String(formData.get("endpoint") ?? "").trim();
  const region = String(formData.get("region") ?? "").trim();
  const bucket = String(formData.get("bucket") ?? "").trim();
  const prefixInput = String(formData.get("prefix") ?? "").trim();
  const accessKeyId = String(formData.get("accessKeyId") ?? "").trim();
  const secretAccessKey = String(formData.get("secretAccessKey") ?? "").trim();

  if (!region) return { ok: false, error: "Region is required." };
  if (!bucket) return { ok: false, error: "Bucket is required." };
  if (!accessKeyId || !secretAccessKey) {
    return { ok: false, error: "Access key and secret are required." };
  }
  if (prefixInput.startsWith("/")) {
    return { ok: false, error: "Prefix must not start with /." };
  }

  return {
    ok: true,
    fields: {
      endpoint: endpoint || undefined,
      region,
      bucket,
      prefix: prefixInput.replace(/\/+$/, "") || undefined,
      accessKeyId,
      secretAccessKey,
    },
  };
}

/**
 * Tries `HeadBucket` and a put+delete probe against the given credentials
 * without ever touching the `connectors` table — the "Test connection"
 * button, exercised before the form is ever submitted.
 */
export async function testS3ConnectionAction(
  formData: FormData,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("connector.test");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const parsed = readS3Form(formData);
  if (!parsed.ok) return parsed;

  const result = await testS3Connection(parsed.fields);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true };
}

/**
 * Creates a global `s3` connector: no `userId`, so a site admin can pick it
 * as a destination for every account's bills.
 */
export async function createS3Connector(
  formData: FormData,
): Promise<ActionResult<{ id: string }>> {
  const admin = await requireSiteAdmin("connector.create");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "A name is required." };
  if (name.length > 80) {
    return { ok: false, error: "Names are limited to 80 characters." };
  }

  const parsed = readS3Form(formData);
  if (!parsed.ok) return parsed;
  const { accessKeyId, secretAccessKey, ...config } = parsed.fields;

  const id = newConnectorId();
  await db.insert(connectors).values({
    id,
    scope: "global",
    userId: null,
    createdBy: admin.id,
    type: "s3",
    name,
    config: config satisfies S3ConnectorConfig satisfies ConnectorConfig,
    credentialsEncrypted: encryptS3Credentials({
      accessKeyId,
      secretAccessKey,
    }),
  });

  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "connector.created",
    targetType: "connector",
    targetId: id,
    metadata: {
      scope: "global",
      type: "s3",
      bucket: config.bucket,
      region: config.region,
      endpoint: config.endpoint ?? null,
    },
  });

  revalidateConnectors();
  return { ok: true, data: { id } };
}

/** Deletes a global connector, unless bill uploads still use it or it
 * holds the only copy of a saved bill. */
export async function deleteGlobalConnector(
  connectorId: string,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("connector.delete");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const blocker = await connectorRemovalBlocker([connectorId]);
  if (blocker) return { ok: false, error: blocker };

  const deleted = await db
    .delete(connectors)
    .where(and(eq(connectors.id, connectorId), eq(connectors.scope, "global")))
    .returning({ id: connectors.id, type: connectors.type });

  if (deleted.length === 0) {
    return { ok: false, error: "That connector no longer exists." };
  }

  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "connector.deleted",
    targetType: "connector",
    targetId: connectorId,
    metadata: { scope: "global", type: deleted[0].type },
  });

  revalidateConnectors();
  return { ok: true };
}
