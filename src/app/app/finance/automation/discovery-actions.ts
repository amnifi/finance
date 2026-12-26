"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { AiUnavailableError } from "@/lib/ai/chat";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { audit, authorize } from "@/lib/finance/action-context";
import { aiLimitReached } from "@/lib/finance/ai-limit";
import {
  type BankPick,
  DISCOVERY_GOALS,
  type DiscoveryGoal,
  type DiscoveryResult,
  draftSuggestion,
  groupSenders,
  kindsOf,
  type SenderGroup,
  SUGGESTIONS_MAX,
} from "@/lib/finance/mail-discovery";
import { aiPickBanks } from "@/lib/finance/mail-discovery-ai";
import { sampleMail, senderVerified } from "@/lib/finance/mail-discovery-gmail";
import { sealPrefill } from "@/lib/finance/mail-discovery-store";
import {
  getMailbox,
  MailboxNeedsReauthError,
  mailboxAccessToken,
} from "@/lib/finance/mailboxes";
import { GmailApiError } from "@/lib/google/gmail";
import { loadStatementAccounts } from "./data";

const refuse = (error: string) => ({ ok: false as const, error });

/** The model's picks, or why there are none. */
async function askModel(
  groups: SenderGroup[],
  user: { id: string; name?: string | null },
): Promise<{ picks: Map<string, BankPick> } | { notice: string }> {
  const limited = await aiLimitReached("action", user.id);
  if (limited) return { notice: limited };
  try {
    const picks = await aiPickBanks(groups, user.name ? [user.name] : []);
    if (!picks) return { notice: "The AI model’s answer couldn’t be used." };
    return picks.size > 0
      ? { picks }
      : { notice: "The AI model recognised no bank among these senders." };
  } catch (error) {
    if (error instanceof AiUnavailableError) return { notice: error.message };
    console.error("[finance] AI bank discovery failed", error);
    return { notice: "The AI model couldn’t be asked." };
  }
}

/**
 * Looks at a small sample of one mailbox and suggests bank rules. It saves no
 * rule and imports nothing. `consent` must be true, and only `useAi` lets
 * anything reach the AI provider; without its answer, senders are suggested
 * by common bank wording and the result says so.
 */
export async function discoverBankMail(input: {
  mailboxId: string;
  goal: DiscoveryGoal;
  consent: boolean;
  useAi: boolean;
}): Promise<ActionResult<DiscoveryResult>> {
  const ctx = await authorize("finance.mail.discover");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  // A public endpoint: the request may hold anything.
  const { mailboxId, goal, consent, useAi } = input ?? {};
  if (consent !== true) {
    return refuse("Agree to Finance looking at a sample of your mail first.");
  }
  if (!DISCOVERY_GOALS.includes(goal)) {
    return refuse("Choose what to look for.");
  }
  const mailbox = await getMailbox(ctx.ownerId, String(mailboxId));
  if (!mailbox) return refuse("Pick a Gmail account first.");
  if (mailbox.status !== "active") {
    return refuse(`Reconnect ${mailbox.email} first.`);
  }

  try {
    const token = await mailboxAccessToken(mailbox);
    const groups: SenderGroup[] = [];
    let sampled = 0;
    // One kind after the other, to stay well within Gmail's per-second quota.
    for (const kind of kindsOf(goal)) {
      const mails = await sampleMail(token, kind);
      sampled += mails.length;
      groups.push(...groupSenders(mails, kind, mailbox.email));
    }

    const asked =
      useAi === true && groups.length > 0
        ? await askModel(groups, ctx.user)
        : null;
    const picks = asked && "picks" in asked ? asked.picks : null;
    const accounts = await loadStatementAccounts(ctx.ownerId);
    const drafts = kindsOf(goal).flatMap((kind) =>
      groups
        .filter((g) => g.kind === kind && (!picks || picks.has(g.id)))
        .slice(0, SUGGESTIONS_MAX)
        .map((g) => draftSuggestion(g, picks?.get(g.id), accounts)),
    );
    const suggestions = await Promise.all(
      drafts.map(async ({ phrases, ...draft }) => ({
        ...draft,
        verified: draft.previews[0]
          ? await senderVerified(token, draft.previews[0].id, draft.sender)
          : null,
        prefill: sealPrefill(ctx.ownerId, {
          kind: draft.kind,
          name: draft.name,
          sender: draft.sender,
          phrases,
          accountId: draft.accountId,
        }),
      })),
    );
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.mail.discovered",
      "finance_mailbox",
      mailbox.id,
      { goal, askedAi: asked !== null },
    );
    return {
      ok: true,
      data: {
        goal,
        mailboxId: mailbox.id,
        mailboxEmail: mailbox.email,
        sampled,
        method: picks ? "ai" : "wording",
        notice: asked && "notice" in asked ? asked.notice : null,
        leftOut: groups.length - suggestions.length,
        suggestions,
      },
    };
  } catch (error) {
    if (error instanceof MailboxNeedsReauthError) {
      revalidatePath("/app/finance/automation", "layout");
      return refuse(
        `Google no longer lets Finance read ${error.email}. Reconnect it and try again.`,
      );
    }
    if (error instanceof GmailApiError) {
      console.error("[finance] mail discovery: Gmail said", error.status);
      return refuse("Gmail didn’t respond. Try again in a minute.");
    }
    console.error("[finance] mail discovery failed", error);
    return refuse("Couldn’t look through your mail. Try again.");
  }
}
