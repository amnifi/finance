import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { listChats } from "@/lib/finance/assistant-chats";
import { getAiConfig, getWebSearchConfig } from "@/lib/settings/store";
import { AssistantWorkspace } from "../_components/assistant-chat";
import { AssistantHeader } from "../_components/assistant-header";

export const metadata: Metadata = {
  title: "Assistant",
  description:
    "Ask about your money and have transactions, accounts, categories and settlements added, changed or removed, each change approved by you.",
};

export const dynamic = "force-dynamic";

/** A fresh chat, with the past ones beside it. */
export default async function FinanceAssistantPage({
  searchParams,
}: PageProps<"/app/finance/assistant">) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const [ai, webSearch, chats, params] = await Promise.all([
    getAiConfig(),
    getWebSearchConfig(),
    listChats({ ownerId, authorId: session.user.id }),
    searchParams,
  ]);
  // A link elsewhere in the app (an overview alert) can open a chat that
  // a question already in the box.
  const ask =
    typeof params.ask === "string" ? params.ask.trim().slice(0, 2000) : "";

  return (
    <div className="space-y-6">
      <AssistantHeader />
      <AssistantWorkspace
        // Keyed on the question too: moving from a plain new chat to one a
        // link opened has to remount, or the box keeps its old content.
        key={ask ? `ask:${ask}` : "new"}
        ready={Boolean(ai?.models.text)}
        webSearch={webSearch !== null}
        chatId={null}
        initial={{ history: [], pending: null }}
        initialModel={null}
        chats={chats}
        ask={ask || null}
      />
    </div>
  );
}
