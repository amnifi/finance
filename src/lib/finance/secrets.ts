import { and, asc, eq, isNotNull } from "drizzle-orm";
import {
  decryptString,
  encryptString,
  SecretboxDecryptError,
} from "@/lib/crypto/secretbox";
import { db } from "@/lib/db";
import {
  financeSecrets,
  financeStatementSources,
} from "@/lib/db/schema/finance";
import { newFinanceSecretId } from "@/lib/ids";

/**
 * Reusable passwords for statement PDFs. The value is sealed under the same
 * key as mailbox tokens. Nothing here trims or checks a value: a password can
 * start or end with a space, and length rules belong to the server action.
 */
const SECRET_ENV_VAR = "GOOGLE_TOKEN_ENCRYPTION_KEY";

/** What the browser may see of a secret: never the value. */
export type SecretView = {
  id: string;
  name: string;
  lastUsedAt: Date | null;
  usedBy: { id: string; sender: string }[];
};

export async function listSecrets(ownerId: string): Promise<SecretView[]> {
  const secrets = await db
    .select({
      id: financeSecrets.id,
      name: financeSecrets.name,
      lastUsedAt: financeSecrets.lastUsedAt,
    })
    .from(financeSecrets)
    .where(eq(financeSecrets.userId, ownerId))
    .orderBy(asc(financeSecrets.name));
  const sources = await db
    .select({
      id: financeStatementSources.id,
      sender: financeStatementSources.sender,
      secretId: financeStatementSources.secretId,
    })
    .from(financeStatementSources)
    .where(
      and(
        eq(financeStatementSources.userId, ownerId),
        isNotNull(financeStatementSources.secretId),
      ),
    );
  return secrets.map((secret) => ({
    ...secret,
    usedBy: sources
      .filter((source) => source.secretId === secret.id)
      .map(({ id, sender }) => ({ id, sender })),
  }));
}

export async function createSecret(
  ownerId: string,
  input: { name: string; value: string },
): Promise<{ id: string }> {
  const id = newFinanceSecretId();
  await db.insert(financeSecrets).values({
    id,
    userId: ownerId,
    name: input.name,
    valueEncrypted: encryptString(input.value, SECRET_ENV_VAR),
  });
  return { id };
}

/** Only the fields passed change. False when the owner has no such secret. */
export async function updateSecret(
  ownerId: string,
  id: string,
  input: { name?: string; value?: string },
): Promise<boolean> {
  const changes: Partial<typeof financeSecrets.$inferInsert> = {};
  if (input.name !== undefined) changes.name = input.name;
  if (input.value !== undefined) {
    changes.valueEncrypted = encryptString(input.value, SECRET_ENV_VAR);
  }
  const rows = await db
    .update(financeSecrets)
    .set(changes)
    .where(and(eq(financeSecrets.userId, ownerId), eq(financeSecrets.id, id)))
    .returning({ id: financeSecrets.id });
  return rows.length > 0;
}

/**
 * Refuses while a statement source reads its PDFs with the secret, naming
 * the senders so the owner knows what to unlink first. The check is not
 * atomic, so a source added in a race is caught by the foreign key (no
 * action) and reported the same way.
 */
export async function deleteSecret(
  ownerId: string,
  id: string,
): Promise<{ deleted: boolean; usedBy: string[] }> {
  const usedBy = await sourceSenders(ownerId, id);
  if (usedBy.length > 0) return { deleted: false, usedBy };
  try {
    const rows = await db
      .delete(financeSecrets)
      .where(and(eq(financeSecrets.userId, ownerId), eq(financeSecrets.id, id)))
      .returning({ id: financeSecrets.id });
    return { deleted: rows.length > 0, usedBy: [] };
  } catch (error) {
    if (!isForeignKeyViolation(error)) throw error;
    return { deleted: false, usedBy: await sourceSenders(ownerId, id) };
  }
}

/**
 * The plain password, for a worker or action that will read a PDF with it.
 * Returns null when the secret is gone or cannot be decrypted (a corrupt row,
 * or one sealed under another server's key). A missing server key still
 * throws: that is a misconfiguration, not a bad stored value. Stamps
 * `lastUsedAt` only when the value was actually opened.
 */
export async function openSecret(
  ownerId: string,
  id: string,
): Promise<string | null> {
  const [row] = await db
    .select({ valueEncrypted: financeSecrets.valueEncrypted })
    .from(financeSecrets)
    .where(and(eq(financeSecrets.userId, ownerId), eq(financeSecrets.id, id)))
    .limit(1);
  if (!row) return null;

  let value: string;
  try {
    value = decryptString(row.valueEncrypted, SECRET_ENV_VAR);
  } catch (error) {
    if (error instanceof SecretboxDecryptError) return null;
    throw error;
  }

  await db
    .update(financeSecrets)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(financeSecrets.userId, ownerId), eq(financeSecrets.id, id)));
  return value;
}

/** Distinct, so two sources from one sender name it once. */
async function sourceSenders(
  ownerId: string,
  secretId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ sender: financeStatementSources.sender })
    .from(financeStatementSources)
    .where(
      and(
        eq(financeStatementSources.userId, ownerId),
        eq(financeStatementSources.secretId, secretId),
      ),
    )
    .orderBy(asc(financeStatementSources.sender));
  return rows.map((row) => row.sender);
}

/** A source row pointing at the secret was added while it was being deleted. */
function isForeignKeyViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } })?.cause;
  return (
    (error as { code?: unknown })?.code === "23503" || cause?.code === "23503"
  );
}
