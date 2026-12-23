import { describe, expect, it } from "vitest";
import {
  type AgentMessage,
  parseArguments,
  toClaudeMessages,
  toCompatibleMessages,
} from "./agent";

const history: AgentMessage[] = [
  { role: "user", text: "What did I spend on food?" },
  {
    role: "assistant",
    text: "Looking.",
    calls: [
      { id: "c1", name: "list_categories", input: {} },
      { id: "c2", name: "search_transactions", input: { month: "2026-09" } },
    ],
  },
  {
    role: "tool",
    results: [
      { id: "c1", name: "list_categories", content: "[]" },
      { id: "c2", name: "search_transactions", content: "nope", error: true },
    ],
  },
];

describe("toCompatibleMessages", () => {
  it("puts the system prompt first and gives each result its own message", () => {
    const out = toCompatibleMessages("sys", history);
    expect(out.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "tool",
    ]);
    expect(out[2]).toMatchObject({
      tool_calls: [
        { id: "c1", function: { name: "list_categories", arguments: "{}" } },
        {
          id: "c2",
          function: { arguments: JSON.stringify({ month: "2026-09" }) },
        },
      ],
    });
    expect(out[4]).toEqual({
      role: "tool",
      tool_call_id: "c2",
      content: "nope",
    });
  });

  it("leaves tool_calls off a plain answer", () => {
    const [, answer] = toCompatibleMessages("sys", [
      { role: "assistant", text: "Hi", calls: [] },
    ]);
    expect(answer).toEqual({ role: "assistant", content: "Hi" });
  });
});

describe("toClaudeMessages", () => {
  it("returns every result of a turn in one user message", () => {
    const out = toClaudeMessages(history);
    expect(out).toHaveLength(3);
    expect(out[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "c1", content: "[]" },
        {
          type: "tool_result",
          tool_use_id: "c2",
          content: "nope",
          is_error: true,
        },
      ],
    });
  });

  it("replays Claude's own blocks unchanged, thinking included", () => {
    const raw = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "c1", name: "list_categories", input: {} },
    ];
    const [turn] = toClaudeMessages([
      { role: "assistant", text: "", calls: [], raw },
    ]);
    expect(turn.content).toBe(raw);
  });

  it("rebuilds a turn another provider answered", () => {
    const [, turn] = toClaudeMessages(history.slice(0, 2));
    expect(turn.content).toEqual([
      { type: "text", text: "Looking." },
      { type: "tool_use", id: "c1", name: "list_categories", input: {} },
      {
        type: "tool_use",
        id: "c2",
        name: "search_transactions",
        input: { month: "2026-09" },
      },
    ]);
  });
});

describe("parseArguments", () => {
  it("reads a JSON object string or an object", () => {
    expect(parseArguments('{"a":1}')).toEqual({ a: 1 });
    expect(parseArguments({ a: 1 })).toEqual({ a: 1 });
  });

  it("falls back to an empty object for anything else", () => {
    expect(parseArguments("")).toEqual({});
    expect(parseArguments("{broken")).toEqual({});
    expect(parseArguments("[1]")).toEqual({});
    expect(parseArguments(null)).toEqual({});
  });
});
