import { beforeEach, describe, expect, it, vi } from "vitest";
import { chat } from "@/lib/ai/chat";
import { type AiReviewItem, aiReviewTransactions } from "./ai";

vi.mock("@/lib/ai/chat", async (original) => ({
  ...(await original<typeof import("@/lib/ai/chat")>()),
  chat: vi.fn(),
}));

const row = (
  id: string,
  source: AiReviewItem["source"],
): AiReviewItem & { payeeHistory: null; signals: string[] } => ({
  id,
  when: "2026-12-01T10:00",
  text: "Asha Sample | Groceries",
  direction: "debit",
  amount: 1250.5,
  account: "A1",
  source,
  payeeHistory: null,
  signals: [],
});

beforeEach(() => {
  vi.mocked(chat).mockReset().mockResolvedValue("{}");
});

describe("aiReviewTransactions wording", () => {
  it("tells the model where each transaction came from", async () => {
    await aiReviewTransactions({
      duplicateGroups: [],
      transactions: [
        row("ftx_manual", "manual"),
        row("ftx_gmail", "gmail"),
        row("ftx_statement", "statement"),
      ],
    });

    const [messages] = vi.mocked(chat).mock.calls[0];
    const sent = JSON.parse(messages[1].content) as {
      transactions: { id: string; source: string }[];
    };
    expect(
      Object.fromEntries(sent.transactions.map((t) => [t.id, t.source])),
    ).toEqual({
      ftx_manual: "typed by owner",
      ftx_gmail: "bank email",
      ftx_statement: "bank statement",
    });
  });
});
