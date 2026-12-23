"use client";

import {
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  type UniqueIdentifier,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderInput,
  GripVertical,
  LoaderCircle,
  Plus,
  Scale,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/actions";
import type {
  FinanceCategory,
  FinanceCategoryKind,
} from "@/lib/db/schema/finance";
import {
  buildCategoryTree,
  type CategoryNode,
  descendantIds,
  flattenCategoryTree,
} from "@/lib/finance/categories";
import type { CategoryUsage } from "@/lib/finance/queries";
import { cn } from "@/lib/utils";
import { moveCategories, moveCategory, seedCategories } from "../actions";
import { deleteCategoryRule, setCategoriesEssential } from "../insight-actions";
import { CategoryDeleteDialog } from "./category-delete-dialog";
import { EssentialSelect } from "./category-essential";
import { CategoryMoveDialog } from "./category-move-dialog";
import { CategoryRowMenu } from "./category-row-menu";
import { CategoryDialog } from "./finance-dialogs";
import { IconButton } from "./icon-button";
import { SelectAll, STICKY_FOOTER } from "./selection-bar";

const KIND_SECTION: Record<
  FinanceCategoryKind,
  { title: string; label: string; text: string; dot: string }
> = {
  expense: {
    title: "Expense",
    label: "Expense",
    text: "text-destructive",
    dot: "bg-destructive",
  },
  income: {
    title: "Income",
    label: "Income",
    text: "text-success",
    dot: "bg-success",
  },
};

export function CategoriesToolbar({
  categories,
}: {
  categories: FinanceCategory[];
}) {
  return (
    <CategoryDialog
      categories={categories}
      trigger={
        <Button size="sm" className="gap-1.5 text-xs">
          <Plus />
          Add category
        </Button>
      }
    />
  );
}

/** Adds the suggested set; anything the owner already has is left alone. */
export function SeedCategoriesButton() {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      className="gap-1.5 text-xs"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await seedCategories();
          toast.add(
            result.ok
              ? { type: "success", title: "Suggested categories added" }
              : { type: "error", title: result.error },
          );
        })
      }
    >
      {pending ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <Sparkles className="size-3.5" />
      )}
      Add suggested categories
    </Button>
  );
}

/** Drop target id: `node:<id>` files under that category, `root:<kind>` at the top. */
type DropTarget =
  | { type: "node"; id: string }
  | { type: "root"; kind: FinanceCategoryKind };

function parseTarget(id: UniqueIdentifier | undefined): DropTarget | null {
  if (typeof id !== "string") return null;
  if (id.startsWith("node:")) return { type: "node", id: id.slice(5) };
  if (id === "root:expense" || id === "root:income") {
    return { type: "root", kind: id.slice(5) as FinanceCategoryKind };
  }
  return null;
}

type DragState = {
  /** The category being dragged, if any. */
  activeId: string | null;
  /** It and everything below it, which travel together. */
  moving: ReadonlySet<string>;
  /** Rows it can't be dropped on: itself, its subtree and its current parent. */
  blocked: ReadonlySet<string>;
  /** Top-level strip it can't be dropped on: the one it already sits in. */
  blockedRoot: FinanceCategoryKind | null;
};

const DragContext = createContext<DragState>({
  activeId: null,
  moving: new Set(),
  blocked: new Set(),
  blockedRoot: null,
});

/** Pointer first; the keyboard sensor has no pointer, so fall back to overlap. */
const collision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  return within.length > 0 ? within : rectIntersection(args);
};

type Mover = (
  id: string,
  parentId: string | null,
  kind: FinanceCategoryKind,
) => Promise<ActionResult>;

/** What every row reads: the search, what is open, what is selected. */
type ViewState = {
  query: string;
  isOpen: (id: string) => boolean;
  toggle: (id: string) => void;
  /** Opens a row for good, e.g. when a drag hovers over it. */
  openRow: (id: string) => void;
  selectMode: boolean;
  selected: ReadonlySet<string>;
  toggleSelected: (id: string) => void;
  byId: ReadonlyMap<string, FinanceCategory>;
  usage: ReadonlyMap<string, CategoryUsage>;
  move: Mover;
};

const ViewContext = createContext<ViewState>({
  query: "",
  isOpen: () => false,
  toggle: () => {},
  openRow: () => {},
  selectMode: false,
  selected: new Set(),
  toggleSelected: () => {},
  byId: new Map(),
  usage: new Map(),
  move: async () => ({ ok: false, error: "Moving is not available here." }),
});

type Move = { id: string; parentId: string | null; kind: FinanceCategoryKind };
type Change =
  | { type: "move"; moves: Move[] }
  | { type: "essential"; ids: string[]; essential: boolean | null };

/** Applies a move, and a kind change travels down to everything below. */
function applyChange(current: FinanceCategory[], change: Change) {
  if (change.type === "essential") {
    const ids = new Set(change.ids);
    return current.map((c) =>
      ids.has(c.id) ? { ...c, essential: change.essential } : c,
    );
  }
  let next = current;
  for (const move of change.moves) {
    const moved = new Set([move.id, ...descendantIds(next, move.id)]);
    next = next.map((c) =>
      c.id === move.id
        ? { ...c, parentId: move.parentId, kind: move.kind }
        : moved.has(c.id)
          ? { ...c, kind: move.kind }
          : c,
    );
  }
  return next;
}

/** `Groceries`, `Groceries and Delivery`, or the generic words for more. */
function namesFor(names: string[]) {
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return "The selected categories";
}

/**
 * Expense and income as editable lists you act on in place. A Select button
 * turns the rows into a selection for moving, re-labelling and deleting
 * together. On a wide screen the merchant rules sit in a column beside them.
 */
/** A search box kept in the URL (`replaceState`, so no history entry per key). */
function useUrlSearch(key: string) {
  const searchParams = useSearchParams();
  const [search, setSearchState] = useState(() => searchParams.get(key) ?? "");
  const setSearch = useCallback(
    (value: string) => {
      setSearchState(value);
      const next = new URLSearchParams(window.location.search);
      if (value) next.set(key, value);
      else next.delete(key);
      const query = next.toString();
      window.history.replaceState(
        null,
        "",
        query ? `?${query}` : window.location.pathname,
      );
    },
    [key],
  );
  return [search, setSearch] as const;
}

export function CategoriesView({
  categories: saved,
  usage,
  aside,
}: {
  categories: FinanceCategory[];
  /** Feeds the delete confirmation only; nothing on the page shows it. */
  usage: CategoryUsage[];
  aside?: ReactNode;
}) {
  const [search, setSearch] = useUrlSearch("q");
  // Expand all opens every row; Collapse all falls back to what was opened by
  // hand. A row closed while everything is open is remembered until then.
  const [expandAll, setExpandAll] = useState(false);
  const [manual, setManual] = useState<ReadonlySet<string>>(new Set());
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<{
    type: "move" | "delete";
    nodes: FinanceCategory[];
  } | null>(null);
  const [categories, change] = useOptimistic(saved, applyChange);
  const [busy, startTransition] = useTransition();
  const dndId = useId();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [overId, setOverId] = useState<UniqueIdentifier | null>(null);
  const tree = useMemo(() => buildCategoryTree(categories), [categories]);
  const byId = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories],
  );
  const usageById = useMemo(
    () => new Map(usage.map((u) => [u.categoryId, u])),
    [usage],
  );

  // Rows that went away (deleted, or by another tab) drop out of the selection.
  const selected = useMemo(
    () => new Set([...picked].filter((id) => byId.has(id))),
    [picked, byId],
  );
  const selectedNodes = useMemo(
    () => flattenCategoryTree(tree).filter((c) => selected.has(c.id)),
    [tree, selected],
  );

  const leaveSelect = () => {
    setSelectMode(false);
    setPicked(new Set());
  };

  // Escape leaves select mode, unless a menu or dialog is open and wants it.
  useEffect(() => {
    if (!selectMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        document.querySelector(
          '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]',
        )
      ) {
        return;
      }
      setSelectMode(false);
      setPicked(new Set());
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectMode]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );

  const active = activeId ? byId.get(activeId) : undefined;
  const drag: DragState = useMemo(() => {
    if (!active) {
      return {
        activeId: null,
        moving: new Set(),
        blocked: new Set(),
        blockedRoot: null,
      };
    }
    const moving = new Set([
      active.id,
      ...descendantIds(categories, active.id),
    ]);
    const blocked = new Set(moving);
    if (active.parentId) blocked.add(active.parentId);
    return {
      activeId: active.id,
      moving,
      blocked,
      blockedRoot: active.parentId ? null : active.kind,
    };
  }, [active, categories]);

  const target = parseTarget(overId ?? undefined);
  const targetLabel = !target
    ? null
    : target.type === "root"
      ? `Top level of ${KIND_SECTION[target.kind].title}`
      : `Under ${byId.get(target.id)?.name ?? "…"}`;

  const reset = () => {
    setActiveId(null);
    setOverId(null);
  };

  /** Moves one category, optimistically, with an Undo on the toast. */
  const performMove: Mover = async (id, parentId, kind) => {
    const category = byId.get(id);
    if (!category)
      return { ok: false, error: "That category no longer exists." };
    const parent = parentId ? byId.get(parentId) : undefined;
    const before = { parentId: category.parentId, kind: category.kind };
    change({ type: "move", moves: [{ id, parentId, kind }] });
    const result = await moveCategory(id, parentId, kind);
    if (!result.ok) {
      toast.add({ type: "error", title: result.error });
      return result;
    }
    const toastId: string = toast.add({
      type: "success",
      title: parent
        ? `Moved ${category.name} under ${parent.name}`
        : `Moved ${category.name} to the top level`,
      description:
        kind !== category.kind
          ? `It’s now an ${kind} category, with everything below it.`
          : undefined,
      timeout: 8000,
      actionProps: {
        children: "Undo",
        onClick: () => {
          toast.close(toastId);
          startTransition(async () => {
            change({ type: "move", moves: [{ id, ...before }] });
            const back = await moveCategory(id, before.parentId, before.kind);
            toast.add(
              back.ok
                ? { type: "success", title: `Moved ${category.name} back` }
                : { type: "error", title: back.error },
            );
          });
        },
      },
    });
    return result;
  };

  /**
   * Moves the selection in one go. Undo files each one back under the parent
   * it came from, one `moveCategories` call per old parent; a category
   * selected under another selected one rides along with its ancestor, so
   * only the topmost are put back.
   */
  const performBulkMove = async (
    nodes: FinanceCategory[],
    parentId: string | null,
    kind: FinanceCategoryKind,
  ): Promise<ActionResult> => {
    const chosen = new Set(nodes.map((c) => c.id));
    const tops = nodes.filter((c) => {
      for (let up = c.parentId; up; up = byId.get(up)?.parentId ?? null) {
        if (chosen.has(up)) return false;
      }
      return true;
    });
    const parent = parentId ? byId.get(parentId) : undefined;
    const resolvedKind = parent?.kind ?? kind;
    change({
      type: "move",
      moves: tops.map((c) => ({ id: c.id, parentId, kind: resolvedKind })),
    });
    const result = await moveCategories(
      nodes.map((c) => c.id),
      parentId,
      kind,
    );
    if (!result.ok) {
      toast.add({ type: "error", title: result.error });
      return result;
    }
    if (result.data.moved === 0) {
      toast.add({ type: "info", title: "They are already there" });
      return { ok: true };
    }
    setPicked(new Set());

    const groups = new Map<
      string,
      { parentId: string | null; kind: FinanceCategoryKind; ids: string[] }
    >();
    for (const c of tops) {
      const key = `${c.parentId ?? ""}|${c.kind}`;
      const group = groups.get(key) ?? {
        parentId: c.parentId,
        kind: c.kind,
        ids: [],
      };
      group.ids.push(c.id);
      groups.set(key, group);
    }
    const names = tops.map((c) => c.name);
    const toastId: string = toast.add({
      type: "success",
      title: parent
        ? `${namesFor(names)} moved under ${parent.name}`
        : `${namesFor(names)} moved to the top level`,
      description: tops.some((c) => c.kind !== resolvedKind)
        ? `Now ${resolvedKind} categories, with everything below them.`
        : undefined,
      timeout: 8000,
      actionProps: {
        children: "Undo",
        onClick: () => {
          toast.close(toastId);
          startTransition(async () => {
            const back = [...groups.values()];
            change({
              type: "move",
              moves: back.flatMap((g) =>
                g.ids.map((id) => ({
                  id,
                  parentId: g.parentId,
                  kind: g.kind,
                })),
              ),
            });
            for (const g of back) {
              const undone = await moveCategories(g.ids, g.parentId, g.kind);
              if (!undone.ok) {
                toast.add({ type: "error", title: undone.error });
                return;
              }
            }
            toast.add({ type: "success", title: "Moved back" });
          });
        },
      },
    });
    return { ok: true };
  };

  const setEssentialMany = (essential: boolean | null) => {
    const ids = selectedNodes.map((c) => c.id);
    startTransition(async () => {
      change({ type: "essential", ids, essential });
      const result = await setCategoriesEssential(ids, essential);
      toast.add(
        result.ok
          ? {
              type: "success",
              title:
                essential === null
                  ? "Set to Auto"
                  : essential
                    ? "Marked as needs"
                    : "Marked as wants",
            }
          : { type: "error", title: result.error },
      );
    });
  };

  const onDragEnd = (event: DragEndEvent) => {
    reset();
    const id = String(event.active.id).replace(/^node:/, "");
    const dropped = parseTarget(event.over?.id);
    const category = byId.get(id);
    if (!dropped || !category) return;
    const parent = dropped.type === "node" ? byId.get(dropped.id) : undefined;
    if (dropped.type === "node" && !parent) return;
    const parentId = parent?.id ?? null;
    const kind =
      parent?.kind ?? (dropped.type === "root" ? dropped.kind : category.kind);
    if (category.parentId === parentId && category.kind === kind) return;

    startTransition(async () => {
      await performMove(id, parentId, kind);
    });
  };

  const query = search.trim().toLowerCase();
  const visible = query ? filterTree(tree, query) : tree;
  // Parents kept only to show where a match sits are not matches themselves.
  const shown = categories.filter((c) =>
    c.name.toLowerCase().includes(query),
  ).length;

  const state: ViewState = {
    query,
    isOpen: (id) => (expandAll ? !closed.has(id) : manual.has(id)),
    toggle: (id) => {
      const flip = (set: ReadonlySet<string>) => {
        const next = new Set(set);
        if (!next.delete(id)) next.add(id);
        return next;
      };
      if (expandAll) setClosed(flip);
      else setManual(flip);
    },
    openRow: (id) => {
      if (expandAll) setClosed((s) => new Set([...s].filter((x) => x !== id)));
      else setManual((s) => new Set(s).add(id));
    },
    selectMode,
    selected,
    toggleSelected: (id) =>
      setPicked((current) => {
        const next = new Set([...current].filter((x) => byId.has(x)));
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    byId,
    usage: usageById,
    move: performMove,
  };

  const hasIncome = selectedNodes.some((c) => c.kind === "income");
  const dialogNodes = bulk?.nodes ?? [];

  return (
    <DndContext
      id={dndId}
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={(event: DragStartEvent) =>
        setActiveId(String(event.active.id).replace(/^node:/, ""))
      }
      onDragOver={(event: DragOverEvent) => setOverId(event.over?.id ?? null)}
      onDragEnd={onDragEnd}
      onDragCancel={reset}
      accessibility={{
        screenReaderInstructions: {
          draggable:
            "To move a category, press space or enter to pick it up. Use the arrow keys to choose where it goes, space or enter to drop it there, or escape to cancel.",
        },
      }}
    >
      <DragContext value={drag}>
        <ViewContext value={state}>
          <div className="space-y-4">
            <header className="flex items-center justify-between gap-2">
              <h1 className="text-xl font-bold tracking-tight sm:text-2xl text-balance">
                Categories
              </h1>
              <div className="flex items-center gap-2">
                {selectMode ? null : (
                  <CategoriesToolbar categories={categories} />
                )}
                <Button
                  type="button"
                  size="sm"
                  variant={selectMode ? "secondary" : "outline"}
                  aria-pressed={selectMode}
                  className={cn(
                    "px-3.5 text-sm font-semibold sm:text-xs",
                    selectMode && "bg-info/10 text-info",
                  )}
                  onClick={() =>
                    selectMode ? leaveSelect() : setSelectMode(true)
                  }
                >
                  {selectMode ? "Done" : "Select"}
                </Button>
              </div>
            </header>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1 sm:max-w-sm">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <label htmlFor={`${dndId}-search`} className="sr-only">
                  Find a category
                </label>
                <Input
                  id={`${dndId}-search`}
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  name="category-search"
                  placeholder="Search categories…"
                  autoComplete="off"
                  className="h-11 rounded-xl bg-card pl-9 sm:h-10"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-11 gap-1.5 bg-card text-xs sm:h-10"
                onClick={() => {
                  setClosed(new Set());
                  setExpandAll((open) => !open);
                }}
              >
                {expandAll ? (
                  <ChevronsDownUp className="size-3.5" />
                ) : (
                  <ChevronsUpDown className="size-3.5" />
                )}
                {expandAll ? "Collapse all" : "Expand all"}
              </Button>
              {query ? (
                <p aria-live="polite" className="sr-only">
                  {shown === 0
                    ? "No category matches"
                    : `${shown} ${shown === 1 ? "match" : "matches"}`}
                </p>
              ) : null}
            </div>

            <div className="space-y-1 text-xs text-pretty text-muted-foreground">
              <p>
                {selectMode ? (
                  "Tap rows to select them, then move, re-label or delete them together. Press Escape or Done to leave."
                ) : (
                  <>
                    <span className="hidden pointer-fine:inline">
                      Drag a category by its grip to file it under another, or
                      use Move to… in its actions menu.
                    </span>
                    <span className="pointer-fine:hidden">
                      To file a category under another, open its actions menu
                      and choose Move to….
                    </span>
                  </>
                )}
              </p>
              <p>
                Need and Want feed the budget split. Auto follows the category
                above; at the top level it counts as a want.
              </p>
              <p>
                <Link
                  href={"/app/finance/transactions?uncategorised=1" as Route}
                  className="inline-flex min-h-11 items-center gap-1 rounded-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:min-h-0"
                >
                  Review uncategorised transactions
                  <ArrowRight aria-hidden="true" className="size-3" />
                </Link>
              </p>
            </div>

            <div className="grid grid-cols-1 items-start gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
              <div className="min-w-0 space-y-2">
                {(["expense", "income"] as const).map((kind) => (
                  <KindSection
                    key={kind}
                    kind={kind}
                    roots={visible.filter((node) => node.kind === kind)}
                    hasAny={tree.some((node) => node.kind === kind)}
                    categories={categories}
                    onSelectAll={(ids, on) =>
                      setPicked((current) => {
                        const next = new Set(current);
                        for (const id of ids) {
                          if (on) next.add(id);
                          else next.delete(id);
                        }
                        return next;
                      })
                    }
                  />
                ))}
              </div>
              {aside ? <div className="min-w-0">{aside}</div> : null}
            </div>

            {selectMode ? (
              <BulkBar
                names={selectedNodes.map((c) => c.name)}
                hasIncome={hasIncome}
                busy={busy}
                onMove={() => setBulk({ type: "move", nodes: selectedNodes })}
                onDelete={() =>
                  setBulk({ type: "delete", nodes: selectedNodes })
                }
                onEssential={setEssentialMany}
              />
            ) : null}
          </div>
        </ViewContext>
      </DragContext>

      {bulk ? (
        <>
          <CategoryMoveDialog
            key={`move:${dialogNodes.map((c) => c.id).join()}`}
            nodes={dialogNodes}
            categories={categories}
            open={bulk.type === "move"}
            onOpenChange={(open) => {
              if (!open) setBulk(null);
            }}
            onMove={(parentId, kind) =>
              performBulkMove(dialogNodes, parentId, kind)
            }
          />
          <CategoryDeleteDialog
            key={`delete:${dialogNodes.map((c) => c.id).join()}`}
            nodes={dialogNodes}
            categories={categories}
            usages={dialogNodes.map((c) => usageById.get(c.id))}
            open={bulk.type === "delete"}
            onOpenChange={(open) => {
              if (!open) setBulk(null);
            }}
            onDeleted={() => setPicked(new Set())}
          />
        </>
      ) : null}

      <DragOverlay dropAnimation={null}>
        {active ? (
          <div className="flex max-w-xs cursor-grabbing items-center gap-2 rounded-xl border border-primary/40 bg-background px-3 py-2 shadow-lift">
            <GripVertical className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{active.name}</p>
              <p
                className={cn(
                  "truncate text-xs",
                  targetLabel ? "text-primary" : "text-muted-foreground",
                )}
              >
                {targetLabel ?? "Drop on a category or the top-level strip"}
              </p>
            </div>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

/** Nodes whose name or a descendant's name contains `query`, pruned to those. */
function filterTree(
  nodes: CategoryNode<FinanceCategory>[],
  query: string,
): CategoryNode<FinanceCategory>[] {
  return nodes.flatMap((node) => {
    const children = filterTree(node.children, query);
    const hit = node.name.toLowerCase().includes(query);
    // A matching category keeps all of its own; otherwise only matches stay.
    if (hit) return [node];
    return children.length > 0 ? [{ ...node, children }] : [];
  });
}

/** The name with every match of the search marked. */
function Highlight({ text }: { text: string }) {
  const { query } = useContext(ViewContext);
  if (!query) return <>{text}</>;
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (
    let at = lower.indexOf(query);
    at >= 0;
    at = lower.indexOf(query, from)
  ) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(
      <mark key={at} className="rounded-sm bg-warning/25 text-inherit">
        {text.slice(at, at + query.length)}
      </mark>,
    );
    from = at + query.length;
  }
  if (parts.length === 0) return <>{text}</>;
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

type RowItem = { node: CategoryNode<FinanceCategory>; depth: number };

/** The rows in tree order: a category, then its children when it is open. */
function flatRows(
  nodes: CategoryNode<FinanceCategory>[],
  open: (node: CategoryNode<FinanceCategory>) => boolean,
  depth = 0,
): RowItem[] {
  return nodes.flatMap((node) => [
    { node, depth },
    ...(node.children.length > 0 && open(node)
      ? flatRows(node.children, open, depth + 1)
      : []),
  ]);
}

/** One kind: a sticky label, its top-level drop strip, and its rows as a card. */
function KindSection({
  kind,
  roots,
  hasAny,
  categories,
  onSelectAll,
}: {
  kind: FinanceCategoryKind;
  /** The top-level categories shown, after the search. */
  roots: CategoryNode<FinanceCategory>[];
  /** Whether the kind has any category at all, searched or not. */
  hasAny: boolean;
  categories: FinanceCategory[];
  onSelectAll: (ids: string[], on: boolean) => void;
}) {
  const section = KIND_SECTION[kind];
  const { query, isOpen, selectMode, selected } = useContext(ViewContext);
  const headingId = useId();
  const rows = flatRows(roots, (node) => Boolean(query) || isOpen(node.id));
  const allIds = flattenCategoryTree(roots).map((c) => c.id);
  const picked = allIds.filter((id) => selected.has(id)).length;

  return (
    <section aria-labelledby={headingId}>
      <div className="sticky top-14 z-10 flex min-h-11 items-center gap-2 bg-background py-1">
        <span
          aria-hidden="true"
          className={cn("size-2 shrink-0 rounded-full", section.dot)}
        />
        <h2 id={headingId} className={cn("text-xs font-bold", section.text)}>
          {section.label}
        </h2>
        <div className="ml-auto flex items-center gap-1">
          {selectMode ? (
            allIds.length > 0 ? (
              <SelectAll
                selected={picked}
                total={allIds.length}
                onChange={(on) => onSelectAll(allIds, on)}
                label={`Select all ${kind}`}
              />
            ) : null
          ) : (
            <CategoryDialog
              categories={categories}
              kind={kind}
              trigger={
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Add ${kind} category`}
                  className="h-11 gap-1 px-2.5 text-xs text-muted-foreground sm:h-8"
                >
                  <Plus className="size-3.5" />
                  Add
                </Button>
              }
            />
          )}
        </div>
      </div>

      <RootDropZone kind={kind} empty={!hasAny} />
      {rows.length > 0 ? (
        <ul className="overflow-hidden surface rounded-2xl">
          {rows.map(({ node, depth }) => (
            <CategoryRow
              key={node.id}
              node={node}
              depth={depth}
              categories={categories}
            />
          ))}
        </ul>
      ) : hasAny && query ? (
        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground text-pretty">
          No {kind} category matches “{query}”.
        </p>
      ) : null}
    </section>
  );
}

/**
 * Where a category lands to become top-level. Shown as the empty-state while
 * the section has none, and as a strip while a drag is in progress.
 */
function RootDropZone({
  kind,
  empty,
}: {
  kind: FinanceCategoryKind;
  empty: boolean;
}) {
  const drag = useContext(DragContext);
  const disabled = !drag.activeId || drag.blockedRoot === kind;
  const { setNodeRef, isOver } = useDroppable({
    id: `root:${kind}`,
    disabled,
  });
  if (!empty && !drag.activeId) return null;
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "mb-2 flex min-h-11 items-center justify-center rounded-xl border border-dashed px-4 py-3 text-center text-xs motion-safe:transition-colors",
        isOver
          ? "border-info bg-info/10 text-info"
          : "border-border text-muted-foreground",
        drag.activeId && disabled && "opacity-50",
      )}
    >
      {drag.activeId
        ? disabled
          ? "Already at the top level here"
          : `Drop here for the top level of ${KIND_SECTION[kind].title}`
        : `No ${kind} categories yet.`}
    </div>
  );
}

/** "Food ›", "Housing › Utilities ›", or "Top level". */
function pathOf(
  node: FinanceCategory,
  byId: ReadonlyMap<string, FinanceCategory>,
) {
  const names: string[] = [];
  const seen = new Set<string>();
  let up = node.parentId ? byId.get(node.parentId) : undefined;
  while (up && !seen.has(up.id)) {
    seen.add(up.id);
    names.unshift(up.name);
    up = up.parentId ? byId.get(up.parentId) : undefined;
  }
  return names.length > 0 ? `${names.join(" › ")} ›` : "";
}

function CategoryRow({
  node,
  depth,
  categories,
}: {
  node: CategoryNode<FinanceCategory>;
  depth: number;
  categories: FinanceCategory[];
}) {
  const {
    query,
    isOpen,
    toggle,
    openRow,
    selectMode,
    selected,
    toggleSelected,
    byId,
    usage,
    move,
  } = useContext(ViewContext);
  const drag = useContext(DragContext);
  const {
    setNodeRef: setDragRef,
    setActivatorNodeRef,
    listeners,
    attributes,
  } = useDraggable({ id: `node:${node.id}`, disabled: selectMode });
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `node:${node.id}`,
    disabled: !drag.activeId || drag.blocked.has(node.id),
  });
  const hasChildren = node.children.length > 0;
  const open = isOpen(node.id);
  // A search shows the matches it kept below, however the row was left.
  const expanded = hasChildren && (open || Boolean(query));
  const path = pathOf(node, byId);
  const isSelected = selected.has(node.id);
  const label = path ? `${path} ${node.name}` : node.name;

  // Hovering a collapsed category during a drag opens it, so a drop can reach
  // its children.
  useEffect(() => {
    if (!isOver || open || !hasChildren) return;
    const timer = setTimeout(() => openRow(node.id), 600);
    return () => clearTimeout(timer);
  }, [isOver, open, hasChildren, openRow, node.id]);

  const text = (
    <span className="min-w-0 flex-1 py-2 pl-1 md:flex md:items-baseline md:gap-2">
      <span className="block truncate text-base font-semibold md:inline">
        <Highlight text={node.name} />
      </span>
      {isOver ? (
        <span className="block truncate text-[13px] font-medium text-primary">
          Drop to move under {node.name}
        </span>
      ) : (
        <span
          className={cn(
            "block truncate text-[13px] text-muted-foreground",
            path ? "md:order-first" : "md:order-last",
          )}
        >
          {path || "Top level"}
        </span>
      )}
    </span>
  );

  return (
    <li
      ref={setDragRef}
      className={cn(
        "border-b border-border last:border-b-0",
        depth > 0 &&
          "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200",
        drag.moving.has(node.id) && "opacity-40",
      )}
    >
      <div
        ref={setDropRef}
        style={{ "--d": Math.min(depth, 4) } as React.CSSProperties}
        className={cn(
          "flex min-h-14 items-center gap-0.5 pr-1 pl-[calc(var(--d)*0.5rem)] motion-safe:transition-colors sm:pr-2 md:gap-1 md:pl-[calc(var(--d)*1.25rem)]",
          isSelected && "bg-info/10",
          isOver && "bg-info/10 ring-2 ring-info ring-inset",
        )}
      >
        {selectMode ? (
          <span className="flex size-12 shrink-0 items-center justify-center">
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => toggleSelected(node.id)}
              aria-label={`Select ${label}`}
              className="size-6 rounded-lg after:-inset-3"
            />
          </span>
        ) : (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...listeners}
            {...attributes}
            aria-label={`Move ${node.name}`}
            title={`Drag to move ${node.name}`}
            className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing pointer-coarse:size-11"
          >
            <GripVertical className="size-4" />
          </button>
        )}
        {hasChildren ? (
          <IconButton
            label={expanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
            aria-expanded={expanded}
            disabled={Boolean(query)}
            onClick={() => toggle(node.id)}
          >
            <ChevronRight
              className={cn(
                "motion-safe:transition-transform motion-safe:duration-200",
                expanded && "rotate-90",
              )}
            />
          </IconButton>
        ) : (
          <span
            aria-hidden="true"
            className="hidden size-8 shrink-0 md:block pointer-coarse:size-11"
          />
        )}
        {selectMode ? (
          // The checkbox names the row; this widens what a tap can hit.
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onClick={() => toggleSelected(node.id)}
            className="flex min-h-14 min-w-0 flex-1 cursor-pointer items-center text-left"
          >
            {text}
          </button>
        ) : (
          text
        )}
        {node.kind === "expense" ? (
          <EssentialSelect node={node} categories={categories} />
        ) : null}
        {selectMode ? null : (
          <CategoryRowMenu
            node={node}
            categories={categories}
            usage={usage.get(node.id)}
            onMove={(parentId, kind) => move(node.id, parentId, kind)}
          />
        )}
      </div>
    </li>
  );
}

/**
 * The select-mode action bar: the selected names, then Move to…, Need/Want
 * and Delete. It floats above the bottom nav on a phone. No count anywhere;
 * the names say what is selected.
 */
function BulkBar({
  names,
  hasIncome,
  busy,
  onMove,
  onDelete,
  onEssential,
}: {
  names: string[];
  hasIncome: boolean;
  busy: boolean;
  onMove: () => void;
  onDelete: () => void;
  onEssential: (essential: boolean | null) => void;
}) {
  const noteId = useId();
  const none = names.length === 0;
  const button =
    "min-h-11 flex-1 gap-1.5 rounded-xl bg-background/15 px-2 text-sm font-semibold text-background hover:bg-background/25 hover:text-background focus-visible:ring-2 focus-visible:ring-background/70 disabled:opacity-45";
  return (
    <div
      role="toolbar"
      aria-label="Actions for the selected categories"
      className={cn(
        STICKY_FOOTER,
        "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-200",
      )}
    >
      <div className="rounded-2xl bg-foreground p-2.5 pl-3.5 text-background shadow-lift">
        <p
          aria-live="polite"
          className="mb-2 truncate text-[13px] text-background/75"
        >
          {none ? (
            "Select categories to act on them"
          ) : (
            <>
              <b className="font-semibold text-background">
                {names.join(", ")}
              </b>{" "}
              selected
            </>
          )}
        </p>
        {hasIncome ? (
          <p id={noteId} className="mb-2 text-xs text-background/75">
            Need and Want apply to expense categories. Deselect the income ones
            to use them.
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={none || busy}
            onClick={onMove}
            className={button}
          >
            <FolderInput className="size-4" />
            Move to…
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={none || hasIncome || busy}
              aria-describedby={hasIncome ? noteId : undefined}
              className={cn(
                "inline-flex items-center justify-center whitespace-nowrap outline-none disabled:pointer-events-none",
                button,
              )}
            >
              <Scale className="size-4" />
              Need/Want
              <ChevronDown aria-hidden="true" className="size-3.5 opacity-70" />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="center" className="min-w-40">
              <DropdownMenuItem
                className="pointer-coarse:min-h-11 pointer-coarse:text-sm"
                onClick={() => onEssential(true)}
              >
                Need
              </DropdownMenuItem>
              <DropdownMenuItem
                className="pointer-coarse:min-h-11 pointer-coarse:text-sm"
                onClick={() => onEssential(false)}
              >
                Want
              </DropdownMenuItem>
              <DropdownMenuItem
                className="pointer-coarse:min-h-11 pointer-coarse:text-sm"
                onClick={() => onEssential(null)}
              >
                Auto
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            disabled={none || busy}
            onClick={onDelete}
            className="min-h-11 flex-1 gap-1.5 rounded-xl bg-destructive px-2 text-sm font-semibold text-white hover:bg-destructive/90 focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-45"
          >
            <Trash2 className="size-4" />
            Delete
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Payment-rail words that start a merchant key and say nothing about who it is. */
const RAIL_WORDS = new Set([
  "upi",
  "pos",
  "neft",
  "imps",
  "rtgs",
  "ach",
  "nach",
  "ecs",
  "atm",
  "vpa",
  "txn",
  "ibl",
]);

/** Two letters for a merchant badge, from its meaningful words. */
function merchantInitials(key: string): string {
  const words = key
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !RAIL_WORDS.has(word) && !/^\d+$/.test(word));
  if (words.length === 0)
    return key.replace(/[^a-z0-9]/gi, "").slice(0, 2) || "?";
  if (words.length === 1) return words[0].slice(0, 2);
  return `${words[0][0]}${words[1][0]}`;
}

export type RuleView = {
  id: string;
  merchantKey: string;
  categoryId: string;
};

/**
 * What the app has learned: each merchant and the category its payments go
 * under. Filing a transaction by hand adds or corrects one.
 */
const RULES_BATCH = 15;

export function CategoryRulesList({
  rules,
  categories,
}: {
  rules: RuleView[];
  categories: FinanceCategory[];
}) {
  const id = useId();
  const [search, setSearch] = useUrlSearch("rq");
  const [limit, setLimit] = useState(RULES_BATCH);
  const [moreBelow, setMoreBelow] = useState(false);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Set when the button loads a batch, so focus follows to the first new row.
  const focusFrom = useRef<number | null>(null);
  // A rule whose category is gone files nothing, so it reads as uncategorised.
  const name = (categoryId: string) =>
    categories.find((c) => c.id === categoryId)?.name ?? "Uncategorised";
  const query = search.trim().toLowerCase();
  const shown = query
    ? rules.filter(
        (rule) =>
          rule.merchantKey.toLowerCase().includes(query) ||
          name(rule.categoryId).toLowerCase().includes(query),
      )
    : rules;
  const visible = shown.slice(0, limit);
  const renderedCount = visible.length;
  const hasMore = shown.length > renderedCount;

  const changeSearch = (value: string) => {
    setSearch(value);
    setLimit(RULES_BATCH);
    scrollerRef.current?.scrollTo({ top: 0 });
  };

  const loadMore = () => setLimit((current) => current + RULES_BATCH);

  // Append the next batch when the sentinel nears the end. The panel scrolls
  // itself from lg up; below that the page does, so the viewport is the root.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    // Re-observing after every batch makes a sentinel that is still in view
    // fire again, so a tall panel keeps filling.
    if (!sentinel || !hasMore || renderedCount === 0) return;
    const wide = window.matchMedia("(min-width: 1024px)");
    let observer: IntersectionObserver | null = null;
    const connect = () => {
      observer?.disconnect();
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setLimit((current) => current + RULES_BATCH);
          }
        },
        {
          root: wide.matches ? scrollerRef.current : null,
          rootMargin: "0px 0px 240px 0px",
        },
      );
      observer.observe(sentinel);
    };
    connect();
    wide.addEventListener("change", connect);
    return () => {
      wide.removeEventListener("change", connect);
      observer?.disconnect();
    };
  }, [hasMore, renderedCount]);

  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the content height changes with these.
  useEffect(measure, [measure, renderedCount, rules.length, query]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the new batch is in the DOM.
  useEffect(() => {
    const from = focusFrom.current;
    if (from === null) return;
    focusFrom.current = null;
    listRef.current
      ?.querySelectorAll<HTMLElement>("li[data-rule] button")
      [from]?.focus();
  }, [renderedCount]);

  return (
    <section
      aria-label="Merchant rules"
      className="flex min-w-0 flex-col overflow-hidden surface rounded-2xl lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6.5rem)]"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3.5 sm:px-5">
        <IconTile icon={Wand2} tone="violet" size="sm" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold tracking-tight text-balance">
            Merchant rules
          </h2>
          <p className="text-xs text-pretty text-muted-foreground">
            Learned from what you file by hand, and used to file new
            transactions automatically.
          </p>
        </div>
      </header>
      {rules.length === 0 ? (
        <p className="m-4 rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground text-pretty">
          None yet. File a transaction under a category and its merchant is
          remembered here.
        </p>
      ) : (
        <>
          {/* Kept while a search is typed, even once a deletion takes the
              list to eight, so the filter can still be cleared. */}
          {rules.length > 8 || search ? (
            <div className="relative shrink-0 border-b border-border/70 bg-card p-2 sm:p-3">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-5 size-4 -translate-y-1/2 text-muted-foreground sm:left-6"
              />
              <label htmlFor={`${id}-rules`} className="sr-only">
                Find a merchant rule
              </label>
              <Input
                id={`${id}-rules`}
                type="search"
                value={search}
                onChange={(event) => changeSearch(event.target.value)}
                name="rule-search"
                placeholder="Find a merchant or category…"
                autoComplete="off"
                className="rounded-xl pl-9"
              />
              {search ? (
                <button
                  type="button"
                  aria-label="Clear the search"
                  onClick={() => changeSearch("")}
                  className="absolute top-1/2 right-3 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground sm:right-4 sm:size-8"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>
          ) : null}
          <div
            ref={scrollerRef}
            onScroll={measure}
            className={cn(
              "min-h-0 flex-1 p-2 sm:p-3 lg:overflow-y-auto lg:overscroll-contain lg:[scrollbar-width:thin]",
              moreBelow && "lg:border-b lg:border-border",
            )}
          >
            {shown.length > 0 ? (
              <>
                <ul ref={listRef} className="divide-y divide-border/70">
                  {visible.map((rule) => (
                    <li
                      key={rule.id}
                      data-rule=""
                      className="flex min-h-11 items-center gap-3 rounded-xl px-2 py-2"
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-info/10 text-xs font-semibold text-info"
                      >
                        {merchantInitials(rule.merchantKey)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {rule.merchantKey}
                        </p>
                        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Tag aria-hidden="true" className="size-3 shrink-0" />
                          <span className="truncate">
                            {name(rule.categoryId)}
                          </span>
                        </p>
                      </div>
                      <ConfirmDialog
                        tone="destructive"
                        title={`Forget ${rule.merchantKey}?`}
                        description="Its transactions keep their category. New ones are no longer filed automatically."
                        confirmLabel="Forget"
                        successMessage="Rule removed"
                        action={() => deleteCategoryRule(rule.id)}
                        trigger={
                          <IconButton
                            label={`Forget ${rule.merchantKey}`}
                            destructive
                          >
                            <Trash2 />
                          </IconButton>
                        }
                      />
                    </li>
                  ))}
                </ul>
                {hasMore ? (
                  <>
                    <div ref={sentinelRef} aria-hidden="true" />
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        focusFrom.current = visible.length;
                        loadMore();
                      }}
                      className="mt-1 min-h-11 w-full text-muted-foreground"
                    >
                      Show more
                    </Button>
                  </>
                ) : null}
              </>
            ) : (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground text-pretty">
                No rule matches “{search.trim()}”.
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
