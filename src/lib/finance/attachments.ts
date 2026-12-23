import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import type { ConnectorRow } from "@/lib/connectors/connector";
import { getGoogleAccessToken } from "@/lib/connectors/google-drive";
import {
  deleteS3Object,
  getS3Object,
  putS3Object,
  resolveS3Key,
} from "@/lib/connectors/s3";
import { db } from "@/lib/db";
import { connectors, type S3ConnectorConfig } from "@/lib/db/schema/connectors";
import {
  financeAttachmentCopies,
  financeAttachments,
} from "@/lib/db/schema/finance";
import { getGoogleConnectionById } from "@/lib/google/connections";
import { deleteFile, downloadFile, uploadSmallFile } from "@/lib/google/drive";
import { newFinanceAttachmentId } from "@/lib/ids";
import type { BillUploadSettings } from "@/lib/settings/bill-uploads";
import type { BillContentType } from "./attachment-files";

/**
 * Where finance bills are stored. The files go to the install's global
 * storage connectors — whichever Drive and S3 connectors a site admin picked
 * in the bill upload settings — and every upload is written to each of them,
 * so "both" means a second copy rather than a choice per file.
 */

/** Connector types a bill can be written to. */
export const BILL_CONNECTOR_TYPES = ["google_drive", "s3"] as const;

/** An upload nobody saved onto a transaction is removed after this long. */
const UNCLAIMED_TTL_MS = 24 * 60 * 60 * 1000;

/** The admin's chosen destinations that still exist and can hold a bill. */
export async function billDestinations(
  settings: BillUploadSettings,
): Promise<(ConnectorRow & { name: string })[]> {
  if (settings.connectorIds.length === 0) return [];
  return db
    .select({
      id: connectors.id,
      name: connectors.name,
      type: connectors.type,
      config: connectors.config,
      credentialsEncrypted: connectors.credentialsEncrypted,
    })
    .from(connectors)
    .where(
      and(
        inArray(connectors.id, settings.connectorIds),
        eq(connectors.scope, "global"),
        inArray(connectors.type, [...BILL_CONNECTOR_TYPES]),
      ),
    );
}

async function driveTokenAndFolder(connector: ConnectorRow) {
  const connectionId = (connector.config as { connectionId?: string })
    .connectionId;
  const connection = connectionId
    ? await getGoogleConnectionById(connectionId)
    : null;
  if (!connection?.driveFolderId) {
    throw new Error("its Google account has no Drive folder");
  }
  return {
    accessToken: await getGoogleAccessToken(connection),
    folderId: connection.driveFolderId,
  };
}

async function writeCopy(
  connector: ConnectorRow,
  ownerId: string,
  attachmentId: string,
  fileName: string,
  contentType: string,
  body: Uint8Array,
): Promise<string> {
  if (connector.type === "s3") {
    const key = resolveS3Key(
      (connector.config as S3ConnectorConfig).prefix,
      `finance/${ownerId}`,
      `${attachmentId}/${fileName}`,
    );
    await putS3Object(connector, key, body, contentType);
    return key;
  }
  // Drive's `drive.file` scope only reaches files inside the folder the app
  // created, so bills go there, named so they sort together.
  const { accessToken, folderId } = await driveTokenAndFolder(connector);
  return uploadSmallFile(
    accessToken,
    folderId,
    `bill-${attachmentId}-${fileName}`,
    contentType,
    body,
  );
}

async function readCopy(
  connector: ConnectorRow,
  objectRef: string,
): Promise<ReadableStream | null> {
  if (connector.type === "s3") return getS3Object(connector, objectRef);
  const { accessToken } = await driveTokenAndFolder(connector);
  return downloadFile(accessToken, objectRef);
}

/** Best effort: a copy that can't be removed is logged, never fatal. */
async function deleteCopy(connector: ConnectorRow, objectRef: string) {
  try {
    if (connector.type === "s3") {
      await deleteS3Object(connector, objectRef);
    } else {
      const { accessToken } = await driveTokenAndFolder(connector);
      await deleteFile(accessToken, objectRef);
    }
  } catch (error) {
    console.error("[finance] failed to delete bill copy", connector.id, error);
  }
}

export type StoredBill = {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  /** Destinations that could not be written; the bill is kept on the rest. */
  failed: string[];
};

/**
 * Writes one bill to every destination and records it, unclaimed until a
 * transaction is saved with it. Succeeds when at least one copy was written:
 * a second destination being down should not lose the receipt, but the
 * caller is told which one missed so it can say so.
 */
export async function storeBill(input: {
  ownerId: string;
  uploadedBy: string;
  destinations: (ConnectorRow & { name: string })[];
  fileName: string;
  contentType: BillContentType;
  body: Uint8Array;
}): Promise<StoredBill | { error: string }> {
  const id = newFinanceAttachmentId();
  const results = await Promise.allSettled(
    input.destinations.map((connector) =>
      writeCopy(
        connector,
        input.ownerId,
        id,
        input.fileName,
        input.contentType,
        input.body,
      ),
    ),
  );

  const written: { connectorId: string; objectRef: string }[] = [];
  const failed: string[] = [];
  results.forEach((result, i) => {
    const connector = input.destinations[i];
    if (result.status === "fulfilled") {
      written.push({ connectorId: connector.id, objectRef: result.value });
    } else {
      failed.push(connector.name);
      console.error(
        "[finance] bill upload failed",
        connector.id,
        result.reason,
      );
    }
  });
  if (written.length === 0) {
    return { error: "The bill couldn't be stored. Try again later." };
  }

  await db.transaction(async (tx) => {
    await tx.insert(financeAttachments).values({
      id,
      userId: input.ownerId,
      fileName: input.fileName,
      contentType: input.contentType,
      sizeBytes: input.body.byteLength,
      uploadedBy: input.uploadedBy,
    });
    await tx
      .insert(financeAttachmentCopies)
      .values(written.map((copy) => ({ attachmentId: id, ...copy })));
  });

  return {
    id,
    fileName: input.fileName,
    contentType: input.contentType,
    sizeBytes: input.body.byteLength,
    failed,
  };
}

/**
 * Opens a bill for reading from the first copy that answers. Scoped to the
 * owner, so an id from another account reads as not found.
 */
export async function openBill(ownerId: string, attachmentId: string) {
  const [attachment] = await db
    .select()
    .from(financeAttachments)
    .where(
      and(
        eq(financeAttachments.id, attachmentId),
        eq(financeAttachments.userId, ownerId),
      ),
    );
  if (!attachment) return null;

  const copies = await db
    .select({
      objectRef: financeAttachmentCopies.objectRef,
      connector: {
        id: connectors.id,
        type: connectors.type,
        config: connectors.config,
        credentialsEncrypted: connectors.credentialsEncrypted,
      },
    })
    .from(financeAttachmentCopies)
    .innerJoin(
      connectors,
      eq(connectors.id, financeAttachmentCopies.connectorId),
    )
    .where(eq(financeAttachmentCopies.attachmentId, attachmentId));

  for (const copy of copies) {
    try {
      const body = await readCopy(copy.connector, copy.objectRef);
      if (body) return { attachment, body };
    } catch (error) {
      console.error("[finance] bill copy unreadable", copy.connector.id, error);
    }
  }
  return { attachment, body: null };
}

/**
 * Deletes bills and every stored copy of them. Rows go first, inside the
 * caller's ownership check; the copies are removed afterwards, best effort,
 * so a storage outage can't leave a bill visible that the owner deleted.
 */
export async function deleteBills(
  ownerId: string,
  attachmentIds: string[],
): Promise<void> {
  if (attachmentIds.length === 0) return;
  const copies = await db
    .select({
      objectRef: financeAttachmentCopies.objectRef,
      connector: {
        id: connectors.id,
        type: connectors.type,
        config: connectors.config,
        credentialsEncrypted: connectors.credentialsEncrypted,
      },
    })
    .from(financeAttachmentCopies)
    .innerJoin(
      financeAttachments,
      eq(financeAttachments.id, financeAttachmentCopies.attachmentId),
    )
    .innerJoin(
      connectors,
      eq(connectors.id, financeAttachmentCopies.connectorId),
    )
    .where(
      and(
        inArray(financeAttachmentCopies.attachmentId, attachmentIds),
        eq(financeAttachments.userId, ownerId),
      ),
    );

  await db
    .delete(financeAttachments)
    .where(
      and(
        inArray(financeAttachments.id, attachmentIds),
        eq(financeAttachments.userId, ownerId),
      ),
    );
  await Promise.all(
    copies.map((copy) => deleteCopy(copy.connector, copy.objectRef)),
  );
}

/** Removes this owner's uploads that were never saved onto a transaction. */
export async function sweepUnclaimedBills(ownerId: string): Promise<void> {
  const stale = await db
    .select({ id: financeAttachments.id })
    .from(financeAttachments)
    .where(
      and(
        eq(financeAttachments.userId, ownerId),
        isNull(financeAttachments.transactionId),
        lt(
          financeAttachments.createdAt,
          new Date(Date.now() - UNCLAIMED_TTL_MS),
        ),
      ),
    );
  await deleteBills(
    ownerId,
    stale.map((row) => row.id),
  );
}
