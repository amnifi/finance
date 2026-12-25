import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError, chat } from "@/lib/ai/chat";
import { heldPicks, type Leftover, leftoversOf } from "./statement-leftovers";
import type {
  BooksOnlyEntry,
  StatementLineView,
  StatementTransaction,
} from "./statement-queries";
import { aiPickLeftovers } from "./statement-suggest";

vi.mock("@/lib/ai/chat", async (original) => ({
  ...(await original<typeof import("@/lib/ai/chat")>()),
  chat: vi.fn(),
}));

const tx = (
  id: string,
  amount: number,
  over: Partial<StatementTransaction> = {},
): StatementTransaction => ({
  id,
  day: "2026-11-14",
  description: `Entry ${id}`,
  amount,
  currency: "INR",
  direction: "debit",
  type: "transaction",
  recordedAt: "2026-11-14T00:00:00.000Z",
  accountName: "Sample savings",
  status: "confirmed",
  ...over,
});
const entry = (
  id: string,
  amount: number,
  over: Partial<BooksOnlyEntry> = {},
): BooksOnlyEntry => ({
  ...tx(id, amount),
  mayBeNext: false,
  suggestion: null,
  ...over,
});
const line = (
  id: string,
  amount: number,
  over: Partial<StatementLineView> = {},
): StatementLineView => ({
  id,
  day: "2026-11-14",
  description: `LINE ${id}`,
  reference: null,
  direction: "debit",
  amount,
  balanceAfter: null,
  outcome: "added",
  transaction: tx(`t${id}`, amount, { status: "needs_review" }),
  candidates: [],
  ...over,
});
const keys = (left: Leftover[]) =>
  Object.fromEntries(left.map((l) => [l.id, l.options.map((o) => o.key)]));

describe("leftoversOf", () => {
  it("offers every set that adds up, and a price that changed a little", () => {
    const left = leftoversOf({
      booksOnly: [entry("e", 50_000)],
      lines: [
        line("a", 20_000),
        line("b", 30_000),
        line("c", 30_000),
        line("d", 52_500),
        line("far", 400_000),
      ],
    });
    expect(keys(left)).toEqual({
      e: ["lines:a,b", "lines:a,c", "lines:d", "lines:b", "lines:c"],
    });
  });

  it("offers a second copy, and leaves lines that are taken", () => {
    const left = leftoversOf({
      booksOnly: [
        entry("e", 50_000),
        entry("f", 9_900, {
          suggestion: { lineIds: ["d"], actions: ["correct"], change: {} },
        }),
      ],
      lines: [
        line("a", 50_000, {
          outcome: "matched",
          transaction: tx("twin", 50_000),
        }),
        line("d", 52_500),
        line("x", 50_000, { outcome: "dismissed", transaction: null }),
      ],
    });
    expect(keys(left)).toEqual({ e: ["copy:twin"] });
  });

  it("offers an unclear line its candidates, and nothing when none fits", () => {
    expect(
      keys(
        leftoversOf({
          booksOnly: [entry("e", 259_200)],
          lines: [
            line("u", 500, {
              outcome: "unclear",
              transaction: null,
              candidates: [tx("p", 500), tx("q", 500)],
            }),
          ],
        }),
      ),
    ).toEqual({ u: ["match:p", "match:q"] });
  });
});

describe("heldPicks", () => {
  const left = leftoversOf({
    booksOnly: [entry("e", 50_000), entry("f", 51_000)],
    lines: [line("a", 52_500), line("b", 49_000)],
  });
  const pick = (id: string, option: string) => ({ id, option, reason: "r" });

  it("drops what isn't on offer, and two that want one line", () => {
    expect([
      ...heldPicks(left, [pick("e", "lines:zzz"), pick("f", "lines:a")]).keys(),
    ]).toEqual(["f"]);
    expect(
      heldPicks(left, [pick("e", "lines:a"), pick("f", "lines:a")]).size,
    ).toBe(0);
    expect(
      heldPicks(left, [pick("e", "lines:b"), pick("f", "lines:a")]).size,
    ).toBe(2);
  });
});

describe("aiPickLeftovers", () => {
  const owner = { name: "Asha Sample", emails: ["asha@example.com"] };
  const left = leftoversOf({
    booksOnly: [
      entry("e", 50_000, {
        description: "Lunch by Asha Sample, a/c 50100000001234",
      }),
    ],
    lines: [line("a", 52_500), line("b", 49_000)],
  });
  beforeEach(() => vi.mocked(chat).mockReset());
  const reply = (...answers: unknown[]) =>
    vi.mocked(chat).mockResolvedValue(JSON.stringify({ answers }));

  it("hides who the owner is, and sends no real ids", async () => {
    reply();
    await aiPickLeftovers(left, owner);
    const sent = JSON.stringify(vi.mocked(chat).mock.calls[0][0][1]);
    expect(sent).toContain("Lunch by");
    for (const secret of ["Asha", "50100000001234", '"e"', "Sample savings"]) {
      expect(sent).not.toContain(secret);
    }
  });

  it("turns a letter into the fix it stood for", async () => {
    reply({ question: "Q1", answer: "B", reason: "Same  shop." });
    const [picked] = await aiPickLeftovers(left, owner);
    expect(picked.id).toBe("e");
    expect(picked.option).toBe(left[0].options[1].key);
    expect(picked.reason).toMatch(/^Same +shop\.$/);
  });

  it.each([
    [{ question: "Q1", answer: null, reason: "No." }],
    [{ question: "Q1", answer: "Z", reason: "Made up." }],
    [{ question: "Q9", answer: "A", reason: "Not asked." }],
    [{ question: "Q1", answer: "A" }],
    [null],
  ])("takes nothing from %j", async (given) => {
    reply(given);
    expect(await aiPickLeftovers(left, owner)).toEqual([]);
  });

  it("says so when the answer can't be read, and asks nothing for nothing", async () => {
    vi.mocked(chat).mockResolvedValue("Sorry, no.");
    await expect(aiPickLeftovers(left, owner)).rejects.toThrow(
      AiUnavailableError,
    );
    vi.mocked(chat).mockClear();
    expect(await aiPickLeftovers([], owner)).toEqual([]);
    expect(chat).not.toHaveBeenCalled();
  });
});
