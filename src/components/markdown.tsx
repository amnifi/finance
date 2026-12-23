import type { ComponentProps, ReactNode } from "react";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { rehypeRevealWords } from "@/lib/markdown-reveal";
import { cn } from "@/lib/utils";

function Pre({ node: _, ...props }: ComponentProps<"pre"> & ExtraProps) {
  return (
    <pre
      className="my-2 overflow-x-auto rounded-xl bg-muted p-3 text-xs [&_code]:bg-transparent [&_code]:p-0"
      {...props}
    />
  );
}

/** The host of an absolute http(s) link, so link text can't hide where it goes. */
export function externalHost(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.host
      : null;
  } catch {
    return null;
  }
}

/**
 * Markdown from a person or a model, as styled HTML. Raw HTML in the text
 * is shown as text, never rendered, and link targets are sanitised by
 * react-markdown, so text that came from an imported email can't inject
 * markup. Images are never loaded, only named. Links open in a new tab and
 * show their host after the text.
 */
const components: Components = {
  p: ({ node: _, ...props }) => (
    <p className="my-2 first:mt-0 last:mb-0" {...props} />
  ),
  ul: ({ node: _, ...props }) => (
    <ul className="my-2 list-disc space-y-1 pl-5" {...props} />
  ),
  ol: ({ node: _, ...props }) => (
    <ol className="my-2 list-decimal space-y-1 pl-5" {...props} />
  ),
  li: ({ node: _, ...props }) => <li className="pl-0.5" {...props} />,
  h1: ({ node: _, ...props }) => (
    <h3 className="mt-3 mb-1.5 text-base font-semibold" {...props} />
  ),
  h2: ({ node: _, ...props }) => (
    <h3 className="mt-3 mb-1.5 text-base font-semibold" {...props} />
  ),
  h3: ({ node: _, ...props }) => (
    <h4 className="mt-3 mb-1 text-sm font-semibold" {...props} />
  ),
  strong: ({ node: _, ...props }) => (
    <strong className="font-semibold" {...props} />
  ),
  // Never fetches a picture. Model output can be steered by text in an
  // imported email, and an image URL carrying data in its query string would
  // leak it to the attacker's server the moment it rendered.
  img: ({ node: _, alt }) => (
    <span className="text-muted-foreground italic">
      [image{alt ? `: ${alt}` : ""}]
    </span>
  ),
  a: ({ node: _, href, children, ...props }) => {
    const host = externalHost(href);
    return (
      <>
        <a
          className="font-medium text-info underline underline-offset-2"
          target="_blank"
          rel="noopener noreferrer nofollow"
          href={href}
          {...props}
        >
          {children}
        </a>
        {host ? (
          <span className="text-xs text-muted-foreground"> ({host})</span>
        ) : null}
      </>
    );
  },
  blockquote: ({ node: _, ...props }) => (
    <blockquote
      className="my-2 border-l-2 border-border pl-3 text-muted-foreground"
      {...props}
    />
  ),
  code: ({ node: _, className, ...props }) => (
    <code
      className={cn(
        "rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]",
        className,
      )}
      {...props}
    />
  ),
  pre: Pre,
  table: ({ node: _, ...props }) => (
    <div className="my-2 overflow-x-auto rounded-xl border border-border">
      <table className="w-full text-left text-xs tabular-nums" {...props} />
    </div>
  ),
  th: ({ node: _, ...props }) => (
    <th
      className="border-b border-border bg-muted/50 px-2.5 py-1.5 font-semibold"
      {...props}
    />
  ),
  td: ({ node: _, ...props }) => (
    <td className="border-b border-border px-2.5 py-1.5" {...props} />
  ),
  hr: () => <hr className="my-3 border-border" />,
};

/**
 * A fenced block's language and text, when the block is a lone fenced
 * code block (```lang ... ```). Inline code never matches.
 */
function fencedBlock(node: unknown): { lang: string; source: string } | null {
  const code = (node as { children?: unknown[] } | undefined)?.children?.[0] as
    | {
        tagName?: string;
        properties?: { className?: unknown };
        children?: { value?: unknown }[];
      }
    | undefined;
  if (code?.tagName !== "code") return null;
  const classes = code.properties?.className;
  const lang = Array.isArray(classes)
    ? classes
        .map(String)
        .find((c) => c.startsWith("language-"))
        ?.slice("language-".length)
    : undefined;
  if (!lang) return null;
  const source = (code.children ?? [])
    .map((child) => (typeof child.value === "string" ? child.value : ""))
    .join("");
  return { lang, source };
}

export function Markdown({
  children,
  className,
  renderBlock,
  revealWords = false,
}: {
  children: string;
  className?: string;
  /**
   * Swaps a fenced code block for something richer, such as a chart drawn
   * from the JSON inside it. Returning null keeps the plain code block.
   */
  renderBlock?: (lang: string, source: string) => ReactNode | null;
  /** Blur the text in word by word, as a reply arrives. */
  revealWords?: boolean;
}) {
  const withBlocks: Components = renderBlock
    ? {
        ...components,
        pre: ({ node, ...props }) => {
          const block = fencedBlock(node);
          const rendered = block ? renderBlock(block.lang, block.source) : null;
          if (!rendered) return <Pre node={node} {...props} />;
          // Keeps the reveal's place in the reading order on the block.
          return (
            <div className={props.className} style={props.style}>
              {rendered}
            </div>
          );
        },
      }
    : components;
  return (
    <div className={cn("min-w-0 wrap-break-word", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={revealWords ? [rehypeRevealWords] : undefined}
        components={withBlocks}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
