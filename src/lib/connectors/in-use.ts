import { and, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { connectors } from "@/lib/db/schema/connectors";
import {
  financeAttachmentCopies,
  financeAttachments,
} from "@/lib/db/schema/finance";
import { getBillUploadSettings } from "@/lib/settings/store";

/**
 * Removing a storage connector cascades into `finance_attachment_copies`, so
 * a bill whose only copy sits on it would still be listed on its transaction
 * with nothing left to open. These checks run before any action that deletes
 * connector rows: deleting an S3 connector, disconnecting a Google account,
 * or turning its Drive off.
 */

/** Saved bills (on a transaction) whose every copy is on `connectorIds`. */
export async function countBillsOnlyOn(connectorIds: string[]) {
  if (connectorIds.length === 0) return 0;
  const elsewhere = db
    .select({ id: financeAttachmentCopies.attachmentId })
    .from(financeAttachmentCopies)
    .where(notInArray(financeAttachmentCopies.connectorId, connectorIds));
  const [row] = await db
    .select({
      n: sql<number>`count(distinct ${financeAttachmentCopies.attachmentId})::int`,
    })
    .from(financeAttachmentCopies)
    .innerJoin(
      financeAttachments,
      eq(financeAttachments.id, financeAttachmentCopies.attachmentId),
    )
    .where(
      and(
        inArray(financeAttachmentCopies.connectorId, connectorIds),
        isNotNull(financeAttachments.transactionId),
        notInArray(financeAttachmentCopies.attachmentId, elsewhere),
      ),
    );
  return row?.n ?? 0;
}

/** Why `connectorIds` can't be removed yet, or null when nothing depends on
 * them. The wording names what to do first. */
export async function connectorRemovalBlocker(
  connectorIds: string[],
): Promise<string | null> {
  if (connectorIds.length === 0) return null;
  const settings = await getBillUploadSettings();
  if (settings.connectorIds.some((id) => connectorIds.includes(id))) {
    return "Bill uploads still write here. Remove it from the bill upload destinations in Settings first.";
  }
  const bills = await countBillsOnlyOn(connectorIds);
  if (bills > 0) {
    return `This holds the only copy of ${bills} saved ${bills === 1 ? "bill" : "bills"}. Removing it would leave ${bills === 1 ? "that bill" : "those bills"} listed with nothing to open, so delete ${bills === 1 ? "it" : "them"} from ${bills === 1 ? "its transaction" : "their transactions"} first.`;
  }
  return null;
}

/** The `google_drive` connector rows a Google connection writes through. */
export async function googleDriveConnectorIds(connectionId: string) {
  const rows = await db
    .select({ id: connectors.id })
    .from(connectors)
    .where(
      and(
        eq(connectors.type, "google_drive"),
        sql`${connectors.config}->>'connectionId' = ${connectionId}`,
      ),
    );
  return rows.map((row) => row.id);
}
