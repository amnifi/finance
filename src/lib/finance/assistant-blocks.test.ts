import { describe, expect, it } from "vitest";
import { parseAssistantBlock } from "./assistant-blocks";

describe("parseAssistantBlock", () => {
  it("ignores ordinary code blocks", () => {
    expect(parseAssistantBlock("json", '{"a": 1}')).toBeNull();
    expect(parseAssistantBlock("ui-unknown", "{}")).toBeNull();
  });

  it("keeps a block that isn't valid JSON or shape as code", () => {
    expect(parseAssistantBlock("ui-stats", "{items: [")).toBeNull();
    expect(parseAssistantBlock("ui-stats", '{"items": []}')).toBeNull();
    expect(
      parseAssistantBlock(
        "ui-stats",
        '{"items": [{"label": "Spent", "value": "₹1,200"}]}',
      ),
    ).toBeNull();
  });

  it("reads stat tiles", () => {
    const block = parseAssistantBlock(
      "ui-stats",
      '{"items": [{"label": "Spent", "value": 1200.5, "change": -3}]}',
    );
    expect(block).toMatchObject({
      kind: "stats",
      items: [{ label: "Spent", value: 1200.5, change: -3 }],
    });
  });

  it("infers a chart's series from the first row's numbers", () => {
    const block = parseAssistantBlock(
      "ui-chart",
      JSON.stringify({
        type: "bar",
        data: [
          { label: "Jan", Spent: 100, Income: 300 },
          { label: "Feb", Spent: "x" },
        ],
      }),
    );
    expect(block).toEqual({
      kind: "chart",
      type: "bar",
      series: ["Spent", "Income"],
      data: [
        { label: "Jan", values: { Spent: 100, Income: 300 } },
        { label: "Feb", values: { Spent: 0, Income: 0 } },
      ],
    });
  });

  it("rejects a chart with no numbers to draw", () => {
    expect(
      parseAssistantBlock(
        "ui-chart",
        '{"type": "line", "data": [{"label": "Jan"}]}',
      ),
    ).toBeNull();
  });

  it("reads an account card, keeping only the last digits", () => {
    expect(
      parseAssistantBlock(
        "ui-card",
        '{"name": "Regalia", "type": "credit_card", "last4": "4821", "balance": 23600, "limit": 300000}',
      ),
    ).toMatchObject({ kind: "card", type: "credit_card", last4: "4821" });
    expect(
      parseAssistantBlock(
        "ui-card",
        '{"name": "Regalia", "last4": "4111111111111111", "balance": 1}',
      ),
    ).toBeNull();
  });

  it("reads a board, a gauge and a card deck", () => {
    expect(
      parseAssistantBlock(
        "ui-board",
        '{"rows": [{"label": "HDFC card", "when": "12 OCT", "amount": 23600}]}',
      ),
    ).toMatchObject({ kind: "board" });
    expect(
      parseAssistantBlock(
        "ui-gauge",
        '{"label": "of limit used", "value": 72, "max": 100}',
      ),
    ).toMatchObject({ kind: "gauge", value: 72 });
    expect(
      parseAssistantBlock("ui-gauge", '{"label": "x", "value": 1, "max": 0}'),
    ).toBeNull();
    expect(
      parseAssistantBlock(
        "ui-cards",
        '{"items": [{"title": "A", "text": "a"}, {"title": "B", "text": "b"}]}',
      ),
    ).toMatchObject({ kind: "cards" });
  });

  it("never reads an inherited key as a block kind", () => {
    expect(parseAssistantBlock("ui-toString", "{}")).toBeNull();
    expect(parseAssistantBlock("ui-__proto__", "{}")).toBeNull();
  });
});
