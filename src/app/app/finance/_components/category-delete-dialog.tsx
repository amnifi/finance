"use client";

import { Trash2 } from "lucide-react";
import { useId, useMemo, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import type { FinanceCategory } from "@/lib/db/schema/finance";
import { categoryPath, descendantIds } from "@/lib/finance/categories";
import type { CategoryUsage } from "@/lib/finance/queries";
import { deleteCategories, deleteCategory } from "../actions";
import { CategorySelect } from "./category-select";

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/**
 * What deleting a category does to what is filed under it, in the words the
 * dialog uses. Only its own filings are touched: subcategories move up a
 * level and keep theirs.
 */
function consequences(usages: (CategoryUsage | undefined)[]) {
  const sum = (pick: (u: CategoryUsage) => number) =>
    usages.reduce((total, u) => total + (u ? pick(u) : 0), 0);
  const txns = sum((u) => u.txnCount);
  const rules = sum((u) => u.ruleCount);
  const bills = sum((u) => u.recurringBillCount);
  const lines = sum((u) => u.settlementItemCount + u.templateItemCount);
  return { txns, rules, bills, lines, any: txns + rules + bills + lines > 0 };
}

/**
 * Delete confirmation with a way out of the damage: pick another category of
 * the same kind and everything filed here moves to it first. One category or
 * a whole selection, whose impact is summed; a mixed selection of expense and
 * income has no common home to reassign to. A responsive dialog, a bottom
 * sheet on a phone.
 */
export function CategoryDeleteDialog({
  nodes,
  categories,
  usages,
  open,
  onOpenChange,
  onDeleted,
}: {
  nodes: FinanceCategory[];
  categories: FinanceCategory[];
  /** Each category's own usage; subcategories are not rolled in. */
  usages: (CategoryUsage | undefined)[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a successful delete, e.g. to leave select mode. */
  onDeleted?: () => void;
}) {
  const several = nodes.length > 1;
  const first = nodes[0];
  const kind = first?.kind ?? "expense";
  const mixed = nodes.some((c) => c.kind !== kind);
  const chosen = useMemo(() => new Set(nodes.map((c) => c.id)), [nodes]);
  // What stays and moves up: children of the doomed that are not doomed.
  const survivors = useMemo(
    () =>
      categories
        .filter((c) => c.parentId && !chosen.has(c.id))
        .filter((c) => {
          let up: string | null = c.parentId;
          const seen = new Set<string>();
          while (up && !seen.has(up)) {
            if (chosen.has(up)) return true;
            seen.add(up);
            up = categories.find((p) => p.id === up)?.parentId ?? null;
          }
          return false;
        }),
    [categories, chosen],
  );
  const childCount = survivors.filter((c) => {
    const parent = categories.find((p) => p.id === c.parentId);
    return parent ? chosen.has(parent.id) : false;
  }).length;
  const parentName =
    !several && first?.parentId
      ? (categories.find((c) => c.id === first.parentId)?.name ?? null)
      : null;

  const id = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState("");

  const used = consequences(usages);
  // Same kind, and not a selected category or anything below one.
  const options = useMemo(() => {
    const blocked = new Set<string>();
    for (const node of nodes) {
      blocked.add(node.id);
      for (const id of descendantIds(categories, node.id)) blocked.add(id);
    }
    return categories.filter((c) => c.kind === kind && !blocked.has(c.id));
  }, [categories, nodes, kind]);
  const kinds = useMemo(() => [kind], [kind]);
  const canReassign = used.any && !mixed && options.length > 0;
  const reassignTo = canReassign ? target : "";
  const targetName = reassignTo
    ? categoryPath(categories, reassignTo).join(" / ")
    : "";

  const verb = (n: number, one: string, many: string) => (n === 1 ? one : many);
  const effects: string[] = [];
  if (used.txns > 0) {
    effects.push(
      reassignTo
        ? `${count(used.txns, "transaction")} ${verb(used.txns, "moves", "move")}`
        : `${count(used.txns, "transaction")} will become uncategorised`,
    );
  }
  if (used.rules > 0) {
    effects.push(
      reassignTo
        ? `${count(used.rules, "merchant rule")} ${verb(used.rules, "moves", "move")}`
        : `${count(used.rules, "merchant rule")} will be deleted`,
    );
  }
  if (used.bills > 0) {
    effects.push(
      reassignTo
        ? `${count(used.bills, "recurring bill")} ${verb(used.bills, "moves", "move")}`
        : `${count(used.bills, "recurring bill")} will be unlinked`,
    );
  }
  if (used.lines > 0) {
    effects.push(
      reassignTo
        ? `${count(used.lines, "settlement line")} ${verb(used.lines, "moves", "move")}`
        : `${count(used.lines, "settlement line")} will be unlinked`,
    );
  }

  const close = (next: boolean) => {
    if (pending) return;
    onOpenChange(next);
    if (!next) {
      setError(null);
      setTarget("");
    }
  };

  const confirm = () => {
    setError(null);
    startTransition(async () => {
      const result =
        several || !first
          ? await deleteCategories(
              nodes.map((c) => c.id),
              reassignTo || null,
            )
          : await deleteCategory(first.id, reassignTo || null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onOpenChange(false);
      setTarget("");
      onDeleted?.();
      const noun = several ? "Categories" : "Category";
      toast.add({
        type: "success",
        title: reassignTo
          ? `${noun} deleted, ${several ? "their" : "its"} filings moved to ${targetName}`
          : `${noun} deleted`,
      });
    });
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <div className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {several ? "Delete these categories?" : `Delete ${first?.name}?`}
            </DialogTitle>
            <DialogDescription>
              {used.any
                ? `Here is what happens to what is filed under ${several ? "them" : "it"}.`
                : several
                  ? "Nothing is filed in them."
                  : "Nothing is filed here."}
              {childCount > 0
                ? ` ${several ? "Subcategories you keep move" : childCount === 1 ? "Its subcategory moves" : `Its ${childCount} subcategories move`} up a level${parentName ? ` to ${parentName}` : ""}${survivors.length > childCount ? ", keeping their own subcategories" : ""}, with everything filed in them.`
                : ""}
            </DialogDescription>
          </DialogHeader>

          {used.any ? (
            <ul
              aria-live="polite"
              className="grid gap-1 rounded-xl border border-border bg-muted/40 p-3 text-xs"
            >
              {effects.map((line) => (
                <li key={line} className="tabular-nums">
                  {line}
                </li>
              ))}
              {reassignTo ? (
                <li className="text-muted-foreground">
                  All of it goes to {targetName}.
                </li>
              ) : null}
            </ul>
          ) : null}

          {used.any && mixed ? (
            <p className="text-xs text-muted-foreground text-pretty">
              Expense and income categories are selected together, so there is
              nowhere to reassign their filings to. Select one kind to reassign.
            </p>
          ) : null}

          {canReassign ? (
            <div className="grid gap-1.5">
              <Label
                htmlFor={`${id}-to`}
                className="text-xs text-muted-foreground"
              >
                Reassign to instead
              </Label>
              <CategorySelect
                id={`${id}-to`}
                value={reassignTo}
                onValueChange={setTarget}
                categories={options}
                kinds={kinds}
                extra={[{ value: "", label: "Don’t reassign" }]}
              />
            </div>
          ) : null}

          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => close(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              loading={pending}
              onClick={confirm}
              className="gap-1.5"
            >
              <Trash2 />
              {reassignTo ? "Reassign and delete" : "Delete"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
