import { and, desc, eq, sql } from "drizzle-orm";
import type { AgentMessage } from "@/lib/ai/agent";
import { db } from "@/lib/db";
import { financeAssistantChats } from "@/lib/db/schema/finance";
import { newFinanceAssistantChatId } from "@/lib/ids";
import type { AssistantModelChoice } from "./assistant-models";
import type { AssistantPendingCall } from "./assistant-pending";

/**
 * Stored assistant chats. A chat belongs to the person who started it and
 * to the account owner whose records it works on; every read and write
 * names both, so a chat is never reachable from another account or by a
 * teammate.
 */

export type ChatOwner = { ownerId: string; authorId: string };

const TITLE_MAX = 80;
/** How many chats the list shows, most recent first. */
export const CHAT_LIST_LIMIT = 100;

const c = financeAssistantChats;

function mine({ ownerId, authorId }: ChatOwner) {
  return and(eq(c.userId, ownerId), eq(c.authorId, authorId));
}

/** A chat's name: its first message, cut at a word near the limit. */
export function chatTitle(message: string): string {
  // Messages are Markdown; the name is plain words.
  const flat = message
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_`~#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= TITLE_MAX) return flat || "New chat";
  const cut = flat.slice(0, TITLE_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > TITLE_MAX / 2 ? cut.slice(0, space) : cut}…`;
}

export type ChatSummary = {
  id: string;
  title: string;
  updatedAt: Date;
  waiting: boolean;
};

export async function listChats(owner: ChatOwner): Promise<ChatSummary[]> {
  return db
    .select({
      id: c.id,
      title: c.title,
      updatedAt: c.updatedAt,
      waiting:
        sql<boolean>`case when jsonb_typeof(${c.pending}) = 'array' then jsonb_array_length(${c.pending}) > 0 else false end`.mapWith(
          Boolean,
        ),
    })
    .from(c)
    .where(mine(owner))
    .orderBy(desc(c.updatedAt))
    .limit(CHAT_LIST_LIMIT);
}

export async function loadChat(owner: ChatOwner, id: string) {
  const [chat] = await db
    .select()
    .from(c)
    .where(and(eq(c.id, id), mine(owner)));
  return chat ?? null;
}

export async function createChat(
  owner: ChatOwner,
  firstMessage: string,
  choice: AssistantModelChoice | null = null,
) {
  const [chat] = await db
    .insert(c)
    .values({
      id: newFinanceAssistantChatId(),
      userId: owner.ownerId,
      authorId: owner.authorId,
      title: chatTitle(firstMessage),
      provider: choice?.provider ?? null,
      model: choice?.model ?? null,
    })
    .returning();
  return chat;
}

/**
 * Writes a chat's new state if nobody else wrote it since `version` was
 * read. Returns the new version, or null when the chat moved on (or is
 * gone) in the meantime and nothing was written.
 */
export async function saveChat(
  owner: ChatOwner,
  id: string,
  version: number,
  state: {
    history: AgentMessage[];
    pending: AssistantPendingCall[] | null;
    /**
     * Holds the chat while approved changes run. Every other save clears
     * it: the results it waited for are what that save records.
     */
    runningUntil?: Date | null;
  },
  /** Undefined keeps the chat's model; null goes back to the default. */
  choice?: AssistantModelChoice | null,
): Promise<number | null> {
  const [saved] = await db
    .update(c)
    .set({
      history: state.history,
      pending: state.pending,
      runningUntil: state.runningUntil ?? null,
      ...(choice === undefined
        ? {}
        : { provider: choice?.provider ?? null, model: choice?.model ?? null }),
      version: version + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(c.id, id), mine(owner), eq(c.version, version)))
    .returning({ version: c.version });
  return saved?.version ?? null;
}

export async function deleteChat(owner: ChatOwner, id: string) {
  const deleted = await db
    .delete(c)
    .where(and(eq(c.id, id), mine(owner)))
    .returning({ id: c.id });
  return deleted.length > 0;
}
