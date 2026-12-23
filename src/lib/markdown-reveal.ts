/**
 * A rehype plugin that readies Markdown for a word-by-word entrance, the
 * look of Motiq's BlurText (src/components/motiq/blur-text.tsx) without a
 * motion component per word: each word becomes a `.reveal-word` span with
 * its place in the reading order as `--w`, and CSS staggers the blur-in
 * from that. A code block or rich block (`pre`) is not split; it gets the
 * place it falls at, so it arrives in turn instead of before the text
 * around it.
 *
 * Only the client styles these classes (globals.css), so a reply that
 * isn't animating renders exactly as before.
 */

type HastText = { type: "text"; value: string };
type HastElement = {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
};
type HastNode =
  | HastText
  | HastElement
  | { type: string; children?: HastNode[] };

/** A block counts as this many words, so the text after it waits a beat. */
const BLOCK_WEIGHT = 6;

function revealProperties(
  properties: Record<string, unknown> | undefined,
  className: string,
  index: number,
): Record<string, unknown> {
  const existing = properties?.className;
  const classes = Array.isArray(existing)
    ? existing
    : typeof existing === "string"
      ? [existing]
      : [];
  return {
    ...properties,
    className: [...classes, className],
    style: `--w:${index}`,
  };
}

export function rehypeRevealWords() {
  return (tree: HastNode) => {
    let index = 0;

    function split(text: string): HastNode[] {
      return text.split(/(\s+)/).flatMap((part): HastNode[] => {
        if (part === "") return [];
        if (/^\s+$/.test(part)) return [{ type: "text", value: part }];
        return [
          {
            type: "element",
            tagName: "span",
            properties: revealProperties(undefined, "reveal-word", index++),
            children: [{ type: "text", value: part }],
          },
        ];
      });
    }

    function walk(node: HastNode) {
      if (!("children" in node) || !node.children) return;
      node.children = node.children.flatMap((child): HastNode[] => {
        if (child.type === "text") return split((child as HastText).value);
        if (child.type === "element") {
          const element = child as HastElement;
          if (element.tagName === "pre") {
            element.properties = revealProperties(
              element.properties,
              "reveal-block",
              index,
            );
            index += BLOCK_WEIGHT;
            return [element];
          }
        }
        walk(child);
        return [child];
      });
    }

    walk(tree);
  };
}
