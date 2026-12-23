import { describe, expect, it } from "vitest";
import { rehypeRevealWords } from "./markdown-reveal";

const text = (value: string) => ({ type: "text", value });
const el = (tagName: string, children: unknown[]) => ({
  type: "element",
  tagName,
  properties: {},
  children,
});

describe("rehypeRevealWords", () => {
  it("numbers words in reading order and gives a block its turn", () => {
    const tree = {
      type: "root",
      children: [
        el("p", [text("Spent "), el("strong", [text("₹1,200")])]),
        el("pre", [el("code", [text("not split")])]),
        el("p", [text("after")]),
      ],
    };
    rehypeRevealWords()(tree as never);
    const [first, block, last] = tree.children as never as {
      properties: { style?: string; className?: string[] };
      children: { properties?: { style?: string }; children?: unknown[] }[];
    }[];
    expect(first.children[0].properties?.style).toBe("--w:0");
    expect(first.children[1]).toMatchObject({ type: "text", value: " " });
    expect(
      (first.children[2].children as { properties: { style: string } }[])[0]
        .properties.style,
    ).toBe("--w:1");
    expect(block.properties).toMatchObject({
      className: ["reveal-block"],
      style: "--w:2",
    });
    expect(block.children[0].children).toEqual([text("not split")]);
    expect(last.children[0].properties?.style).toBe("--w:8");
  });
});
