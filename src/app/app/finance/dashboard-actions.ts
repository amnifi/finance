"use server";

import { and, desc, eq, like, sql } from "drizzle-orm";
import type { ActionResult } from "@/lib/actions";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import { financeAssistantChats as chats } from "@/lib/db/schema/finance";
import { audit, authorize } from "@/lib/finance/action-context";
import { layoutSchema, parseDashboard } from "@/lib/finance/dashboard";
import { newFinanceAssistantChatId } from "@/lib/ids";

const prefix = "Dashboard · ";
export async function saveDashboard(
  raw: unknown,
): Promise<ActionResult<{ id: string }>> {
  const access = await authorize("finance.dashboard.save");
  if (!access) return { ok: false, error: ACCESS_DENIED_ERROR };
  const layout = layoutSchema.safeParse(raw);
  if (!layout.success)
    return { ok: false, error: "Check the dashboard title and panels." };
  const id = newFinanceAssistantChatId();
  await db.insert(chats).values({
    id,
    userId: access.ownerId,
    authorId: access.user.id,
    title: prefix + layout.data.title,
    history: [
      { role: "user", text: "Open my saved dashboard." },
      {
        role: "assistant",
        text: `\`\`\`ui-dashboard\n${JSON.stringify(layout.data)}\n\`\`\``,
        calls: [],
      },
    ],
  });
  await audit(
    access.user.id,
    access.ownerId,
    "finance.dashboard.saved",
    "finance_assistant_chat",
    id,
  );
  return { ok: true, data: { id } };
}

export async function listDashboards(offset = 0) {
  const access = await authorize("finance.dashboard.list");
  if (!access) return { ok: false as const, error: ACCESS_DENIED_ERROR };
  const rows = await db
    .select({ id: chats.id, text: sql<string>`${chats.history}->1->>'text'` })
    .from(chats)
    .where(
      and(
        eq(chats.userId, access.ownerId),
        eq(chats.authorId, access.user.id),
        like(chats.title, `${prefix}%`),
        sql`${chats.history}->0->>'text' = 'Open my saved dashboard.'`,
      ),
    )
    .orderBy(desc(chats.updatedAt), chats.id)
    .offset(Number.isSafeInteger(offset) && offset > 0 ? offset : 0)
    .limit(21);
  return {
    ok: true as const,
    data: {
      more: rows.length > 20,
      dashboards: rows.slice(0, 20).flatMap(({ id, text }) => {
        const layout = parseDashboard(text?.split("\n")[1] ?? "");
        return layout ? [{ id, ...layout }] : [];
      }),
    },
  };
}
