"use client";

import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "cn";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  SearchIcon,
} from "lucide-react";
import * as React from "react";
import type { FinanceCategoryKind } from "@/lib/db/schema/finance";
import {
  buildCategoryTree,
  CATEGORY_KIND_LABEL,
  type CategoryLike,
  type CategoryNode,
} from "@/lib/finance/categories";

/**
 * A category picker that shows the tree as it is: the top-level categories
 * first, each opening onto its subcategories. Searching shows every match
 * with the categories above it, so a subcategory is found without knowing
 * where it lives.
 */

/** A choice above the tree, such as "Uncategorised" or "All". */
type Extra = { value: string; label: string };

/** A line of the list as drawn, in order. */
type Line =
  | { type: "heading"; key: string; label: string }
  | { type: "extra"; key: string; value: string; label: string }
  | {
      type: "node";
      key: string;
      node: CategoryNode<CategoryLike>;
      open: boolean;
    };

const FIELD_LOOK =
  "h-11 w-full rounded-lg border border-input bg-card pr-2.5 pl-3 text-sm shadow-xs transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-1 aria-invalid:ring-destructive/20 sm:h-10 dark:bg-input/20 dark:hover:bg-input/40";

const ROW =
  "flex min-h-11 w-full min-w-0 items-center gap-1 rounded-lg pr-8 text-left text-sm select-none sm:min-h-9";

export function CategorySelect({
  value: valueProp,
  defaultValue = "",
  onValueChange,
  categories,
  kinds,
  extra = [],
  text,
  name,
  required,
  disabled,
  placeholder = "Category",
  unstyled,
  className,
  onKeyDown,
  ...props
}: Omit<
  React.ComponentProps<"button">,
  "value" | "defaultValue" | "onChange" | "children" | "type"
> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  categories: readonly CategoryLike[];
  /** Which trees to offer, in order. Every kind present by default. */
  kinds?: readonly FinanceCategoryKind[];
  extra?: Extra[];
  /** Shown when the value is neither a category nor an extra (typed text). */
  text?: string;
  /** Submits the value with a form under this name. */
  name?: string;
  required?: boolean;
  placeholder?: string;
  /** Drops the field look, for a trigger whose `className` brings its own. */
  unstyled?: boolean;
}) {
  const listId = React.useId();
  const byId = React.useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories],
  );
  const trees = React.useMemo(() => {
    const all = buildCategoryTree(categories);
    const order =
      kinds ??
      (Object.keys(CATEGORY_KIND_LABEL) as FinanceCategoryKind[]).filter((k) =>
        all.some((n) => n.kind === k),
      );
    return order
      .map((kind) => ({ kind, nodes: all.filter((n) => n.kind === kind) }))
      .filter((t) => t.nodes.length > 0);
  }, [categories, kinds]);
  const parents = React.useMemo(
    () => categories.filter((c) => categories.some((d) => d.parentId === c.id)),
    [categories],
  );

  const [own, setOwn] = React.useState(defaultValue);
  const value = valueProp ?? own;
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
  const [active, setActive] = React.useState(0);
  const list = React.useRef<HTMLDivElement>(null);
  const search = React.useRef<HTMLInputElement>(null);

  const chosen = byId.get(value);
  // Text that names no category (pasted, say) is shown as it is, rather
  // than as the empty choice it would otherwise read as.
  const chosenExtra =
    chosen || text ? undefined : extra.find((e) => e.value === value);
  const label = chosen
    ? pathOf(byId, chosen.id)
    : text || chosenExtra?.label || placeholder;
  const empty = !chosenExtra && !chosen && !text;

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      // Open where the current choice is.
      const above = new Set<string>();
      let parent = chosen?.parentId;
      while (parent && !above.has(parent)) {
        above.add(parent);
        parent = byId.get(parent)?.parentId;
      }
      setExpanded(above);
      setQuery("");
    }
  }

  const needle = query.trim().toLowerCase();
  const lines = React.useMemo(() => {
    const out: Line[] = [];
    if (!needle) {
      for (const e of extra)
        out.push({ type: "extra", key: `x:${e.value}`, ...e });
    }
    // While searching, a node shows if it or anything below it matches, and
    // every shown node is open.
    const matches = (node: CategoryNode<CategoryLike>): boolean =>
      node.name.toLowerCase().includes(needle) || node.children.some(matches);
    const walk = (nodes: CategoryNode<CategoryLike>[]) => {
      for (const node of nodes) {
        if (needle && !matches(node)) continue;
        const isOpen = needle ? true : expanded.has(node.id);
        out.push({ type: "node", key: node.id, node, open: isOpen });
        if (isOpen) walk(node.children);
      }
    };
    for (const tree of trees) {
      if (trees.length > 1) {
        const before = out.length;
        out.push({
          type: "heading",
          key: `h:${tree.kind}`,
          label: CATEGORY_KIND_LABEL[tree.kind],
        });
        walk(tree.nodes);
        if (out.length === before + 1) out.pop();
      } else {
        walk(tree.nodes);
      }
    }
    return out;
  }, [needle, extra, trees, expanded]);

  const choosable = lines.filter((l) => l.type !== "heading");
  const activeLine = choosable[Math.min(active, choosable.length - 1)];

  // Keep the highlighted line on the selection when the list is redrawn.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on open or search only
  React.useEffect(() => {
    if (!open) return;
    const at = needle
      ? choosable.findIndex(
          (l) =>
            l.type === "node" && l.node.name.toLowerCase().includes(needle),
        )
      : choosable.findIndex(
          (l) =>
            (l.type === "extra" && l.value === value) ||
            (l.type === "node" && l.node.id === value),
        );
    setActive(Math.max(0, at));
  }, [open, needle]);

  React.useEffect(() => {
    if (!open || !activeLine) return;
    list.current
      ?.querySelector(`[data-key="${CSS.escape(activeLine.key)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeLine]);

  function toggle(id: string, to?: boolean) {
    setExpanded((current) => {
      const next = new Set(current);
      const want = to ?? !next.has(id);
      if (want) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function pick(next: string) {
    if (valueProp === undefined) setOwn(next);
    onValueChange?.(next);
    setOpen(false);
  }

  function onSearchKey(event: React.KeyboardEvent<HTMLInputElement>) {
    const line = activeLine;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((i) =>
        Math.min(Math.max(i + step, 0), Math.max(choosable.length - 1, 0)),
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (line?.type === "extra") pick(line.value);
      else if (line?.type === "node") pick(line.node.id);
    } else if (
      line?.type === "node" &&
      !needle &&
      (event.key === "ArrowRight" || event.key === "ArrowLeft")
    ) {
      // The arrows open and close a category; with the search box empty
      // there is no text cursor for them to move.
      event.preventDefault();
      if (event.key === "ArrowRight") {
        if (line.node.children.length > 0) toggle(line.node.id, true);
      } else if (line.open) {
        toggle(line.node.id, false);
      } else if (line.node.parentId) {
        const at = choosable.findIndex(
          (l) => l.type === "node" && l.node.id === line.node.parentId,
        );
        if (at >= 0) setActive(at);
      }
    }
  }

  const trigger = (
    <PopoverPrimitive.Trigger
      data-slot="category-select-trigger"
      disabled={disabled}
      className={cn(
        "flex cursor-default items-center gap-1.5 text-left select-none",
        !unstyled && FIELD_LOOK,
        className,
        empty && "text-muted-foreground",
      )}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        // Typing on the closed field starts a search.
        if (
          event.key.length === 1 &&
          event.key !== " " &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          event.preventDefault();
          onOpenChange(true);
          setQuery(event.key);
        }
      }}
      {...props}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ChevronDownIcon
        aria-hidden="true"
        className="pointer-events-none size-4 shrink-0 text-muted-foreground"
      />
    </PopoverPrimitive.Trigger>
  );

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {name ? (
        <span data-slot="category-select" className="relative block min-w-0">
          {trigger}
          {/* A real input rather than a hidden one, so `required` is
              checked and the browser's message points at the field. */}
          <input
            tabIndex={-1}
            aria-hidden="true"
            name={name}
            value={value}
            required={required}
            disabled={disabled}
            onChange={() => {}}
            onFocus={(event) =>
              event.currentTarget.parentElement
                ?.querySelector<HTMLElement>(
                  "[data-slot=category-select-trigger]",
                )
                ?.focus()
            }
            className="pointer-events-none absolute inset-x-0 bottom-0 h-px w-full opacity-0"
          />
        </span>
      ) : (
        trigger
      )}

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          align="start"
          sideOffset={4}
          className="isolate z-50"
        >
          <PopoverPrimitive.Popup
            initialFocus={search}
            className="flex max-h-[min(26rem,var(--available-height))] w-[max(var(--anchor-width),17rem)] max-w-(--available-width) origin-(--transform-origin) flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
          >
            <div className="flex items-center gap-2 border-b border-border px-3">
              <SearchIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <input
                ref={search}
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={
                  activeLine ? `${listId}-${activeLine.key}` : undefined
                }
                aria-label="Search categories"
                placeholder="Search categories…"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onSearchKey}
                className="h-11 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:h-10 sm:text-sm"
              />
            </div>
            {parents.length > 0 && !needle ? (
              <div className="flex items-center gap-1 border-b border-border px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => setExpanded(new Set(parents.map((c) => c.id)))}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground sm:h-7"
                >
                  <ChevronsUpDownIcon className="size-3.5" />
                  Expand all
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(new Set())}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground sm:h-7"
                >
                  <ChevronsDownUpIcon className="size-3.5" />
                  Collapse all
                </button>
              </div>
            ) : null}
            <div
              ref={list}
              id={listId}
              role="listbox"
              aria-label="Categories"
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
            >
              {lines.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-muted-foreground text-pretty">
                  No categories match.
                </p>
              ) : null}
              {lines.map((line) => {
                if (line.type === "heading") {
                  return (
                    <div
                      key={line.key}
                      className="px-2 pt-2 pb-1 text-xs font-semibold text-muted-foreground"
                    >
                      {line.label}
                    </div>
                  );
                }
                const isActive = line.key === activeLine?.key;
                const lineValue =
                  line.type === "extra" ? line.value : line.node.id;
                const selected = lineValue === value;
                const depth = line.type === "node" ? line.node.depth : 0;
                const hasChildren =
                  line.type === "node" && line.node.children.length > 0;
                return (
                  <div
                    key={line.key}
                    data-key={line.key}
                    className={cn(
                      "relative flex items-center rounded-lg",
                      isActive && "bg-accent text-accent-foreground",
                    )}
                    style={{ paddingLeft: `${depth * 1}rem` }}
                  >
                    {line.type === "node" ? (
                      hasChildren ? (
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={`${line.open ? "Collapse" : "Expand"} ${line.node.name}`}
                          disabled={Boolean(needle)}
                          onClick={() => toggle(line.node.id)}
                          className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 sm:size-9"
                        >
                          {line.open ? (
                            <ChevronDownIcon className="size-4" />
                          ) : (
                            <ChevronRightIcon className="size-4" />
                          )}
                        </button>
                      ) : (
                        <span className="size-11 shrink-0 sm:size-9" />
                      )
                    ) : null}
                    <div
                      id={`${listId}-${line.key}`}
                      role="option"
                      aria-selected={selected}
                      tabIndex={-1}
                      onPointerMove={() =>
                        setActive(
                          choosable.findIndex((l) => l.key === line.key),
                        )
                      }
                      onClick={() => pick(lineValue)}
                      onKeyDown={() => {}}
                      className={cn(
                        ROW,
                        "cursor-default",
                        line.type === "extra" && "pl-2",
                        line.type === "node" && depth === 0 && "font-medium",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {line.type === "extra" ? line.label : line.node.name}
                      </span>
                      {hasChildren && line.type === "node" ? (
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {line.node.children.length}
                        </span>
                      ) : null}
                    </div>
                    {selected ? (
                      <CheckIcon className="pointer-events-none absolute right-2 size-4" />
                    ) : null}
                  </div>
                );
              })}
            </div>
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/** "Food & Dining / Groceries", for the closed field. */
function pathOf(byId: Map<string, CategoryLike>, id: string): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.unshift(current.name);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return names.join(" / ");
}
