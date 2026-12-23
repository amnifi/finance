import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { listChats, loadChat } from "@/lib/finance/assistant-chats";
import type { AssistantModelChoice } from "@/lib/finance/assistant-models";
import { getAiConfig, getWebSearchConfig } from "@/lib/settings/store";
import { AssistantWorkspace } from "../../_components/assistant-chat";
import { AssistantHeader } from "../../_components/assistant-header";

export const metadata: Metadata = { title: "Assistant" };

export const dynamic = "force-dynamic";

/** A stored chat, opened to read again or carry on. */
export default async function FinanceAssistantChatPage({
  params,
}: PageProps<"/app/finance/assistant/[chatId]">) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  const { chatId } = await params;
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const owner = { ownerId, authorId: session.user.id };
  const [ai, webSearch, chat, chats] = await Promise.all([
    getAiConfig(),
    getWebSearchConfig(),
    loadChat(owner, chatId),
    listChats(owner),
  ]);
  if (!chat) notFound();

  return (
    <div className="space-y-6">
      <AssistantHeader />
      <AssistantWorkspace
        key={chat.id}
        ready={Boolean(ai?.models.text)}
        webSearch={webSearch !== null}
        chatId={chat.id}
        initial={{ history: chat.history, pending: chat.pending }}
        initialModel={
          chat.provider && chat.model
            ? {
                provider: chat.provider as AssistantModelChoice["provider"],
                model: chat.model,
              }
            : null
        }
        chats={chats}
      />
    </div>
  );
}
