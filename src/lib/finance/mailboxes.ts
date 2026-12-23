import { and, eq } from "drizzle-orm";
import {
  decryptString,
  encryptString,
  SecretboxDecryptError,
} from "@/lib/crypto/secretbox";
import { db } from "@/lib/db";
import { type FinanceMailbox, financeMailboxes } from "@/lib/db/schema/finance";
import {
  isUnusableGrantError,
  refreshGoogleAccessToken,
} from "@/lib/google/oauth";
import { newFinanceMailboxId } from "@/lib/ids";

const TOKEN_ENV_VAR = "GOOGLE_TOKEN_ENCRYPTION_KEY";

/** What the browser may see of a mailbox: never the token. */
export type MailboxView = Pick<
  FinanceMailbox,
  "id" | "email" | "status" | "lastError" | "createdAt"
>;

export class MailboxNeedsReauthError extends Error {
  constructor(public readonly email: string) {
    super(`${email} needs to be reconnected`);
    this.name = "MailboxNeedsReauthError";
  }
}

export async function listMailboxes(ownerId: string): Promise<MailboxView[]> {
  return db
    .select({
      id: financeMailboxes.id,
      email: financeMailboxes.email,
      status: financeMailboxes.status,
      lastError: financeMailboxes.lastError,
      createdAt: financeMailboxes.createdAt,
    })
    .from(financeMailboxes)
    .where(eq(financeMailboxes.userId, ownerId))
    .orderBy(financeMailboxes.createdAt);
}

/** Scoped to the owner, so an id from another account never resolves. */
export async function getMailbox(
  ownerId: string,
  mailboxId: string,
): Promise<FinanceMailbox | null> {
  const [row] = await db
    .select()
    .from(financeMailboxes)
    .where(
      and(
        eq(financeMailboxes.userId, ownerId),
        eq(financeMailboxes.id, mailboxId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Reconnecting an address replaces its token and clears `needs_reauth`. */
export async function upsertMailbox(input: {
  ownerId: string;
  addedBy: string;
  email: string;
  refreshToken: string;
  scope: string;
}): Promise<FinanceMailbox> {
  const refreshTokenEncrypted = encryptString(
    input.refreshToken,
    TOKEN_ENV_VAR,
  );
  const [row] = await db
    .insert(financeMailboxes)
    .values({
      id: newFinanceMailboxId(),
      userId: input.ownerId,
      addedBy: input.addedBy,
      email: input.email,
      refreshTokenEncrypted,
      scope: input.scope,
    })
    .onConflictDoUpdate({
      target: [financeMailboxes.userId, financeMailboxes.email],
      set: {
        addedBy: input.addedBy,
        refreshTokenEncrypted,
        scope: input.scope,
        status: "active",
        lastError: null,
      },
    })
    .returning();
  accessTokens.delete(row.id);
  return row;
}

/**
 * Returns whether a row went, and its token so the caller can revoke it at
 * Google — null when it no longer decrypts, which leaves nothing to revoke.
 */
export async function deleteMailbox(
  ownerId: string,
  mailboxId: string,
): Promise<{ deleted: boolean; refreshToken: string | null }> {
  const [row] = await db
    .delete(financeMailboxes)
    .where(
      and(
        eq(financeMailboxes.userId, ownerId),
        eq(financeMailboxes.id, mailboxId),
      ),
    )
    .returning({ token: financeMailboxes.refreshTokenEncrypted });
  accessTokens.delete(mailboxId);
  if (!row) return { deleted: false, refreshToken: null };
  try {
    return {
      deleted: true,
      refreshToken: decryptString(row.token, TOKEN_ENV_VAR),
    };
  } catch {
    return { deleted: true, refreshToken: null };
  }
}

async function markNeedsReauth(mailbox: FinanceMailbox, reason: string) {
  accessTokens.delete(mailbox.id);
  await db
    .update(financeMailboxes)
    .set({ status: "needs_reauth", lastError: reason })
    .where(eq(financeMailboxes.id, mailbox.id));
}

/**
 * Access tokens live an hour; reusing one across the searches of a session
 * saves a token round trip per page. Per process and in memory: losing it
 * costs one refresh, nothing more.
 */
const accessTokens = new Map<string, { token: string; expiresAt: number }>();

/**
 * A fresh access token for `mailbox`. A revoked, expired or foreign-client
 * grant (`isUnusableGrantError`), or a token sealed under another server's
 * key, marks the mailbox `needs_reauth` and throws `MailboxNeedsReauthError` — reconnecting is the only fix for either.
 */
export async function mailboxAccessToken(
  mailbox: FinanceMailbox,
): Promise<string> {
  const cached = accessTokens.get(mailbox.id);
  if (cached && cached.expiresAt > Date.now()) return cached.token;

  let refreshToken: string;
  try {
    refreshToken = decryptString(mailbox.refreshTokenEncrypted, TOKEN_ENV_VAR);
  } catch (error) {
    if (error instanceof SecretboxDecryptError) {
      await markNeedsReauth(
        mailbox,
        "stored refresh token could not be decrypted with this server's key",
      );
      throw new MailboxNeedsReauthError(mailbox.email);
    }
    throw error;
  }

  try {
    const tokens = await refreshGoogleAccessToken(refreshToken);
    accessTokens.set(mailbox.id, {
      token: tokens.access_token,
      expiresAt: Date.now() + Math.max(60, tokens.expires_in - 300) * 1000,
    });
    return tokens.access_token;
  } catch (error) {
    if (isUnusableGrantError(error)) {
      await markNeedsReauth(mailbox, error.message);
      throw new MailboxNeedsReauthError(mailbox.email);
    }
    throw error;
  }
}
