"use client";

import { FolderInput } from "lucide-react";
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
import type { ActionResult } from "@/lib/actions";
import type {
  FinanceCategory,
  FinanceCategoryKind,
} from "@/lib/db/schema/finance";
import { CATEGORY_KIND_LABEL, descendantIds } from "@/lib/finance/categories";
import { CategorySelect } from "./category-select";

const ROOT = "root:";

/**
 * The touch-first way to move categories: pick where they go from the tree
 * instead of dragging. One category or a whole selection. Offers every
 * category except the moving ones and what is below them, plus the top level
 * of each kind. A responsive dialog, a bottom sheet on a phone.
 */
export function CategoryMoveDialog({
  nodes,
  categories,
  open,
  onOpenChange,
  onMove,
}: {
  nodes: FinanceCategory[];
  categories: FinanceCategory[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMove: (
    parentId: string | null,
    kind: FinanceCategoryKind,
  ) => Promise<ActionResult>;
}) {
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const several = nodes.length > 1;
  const first = nodes[0];
  // Where they all sit now, when that is one place; otherwise nowhere yet.
  const slot = (c: FinanceCategory) => c.parentId ?? `${ROOT}${c.kind}`;
  const current =
    first && nodes.every((c) => slot(c) === slot(first)) ? slot(first) : "";
  const [value, setValue] = useState(current);

  const options = useMemo(() => {
    const blocked = new Set<string>();
    for (const node of nodes) {
      blocked.add(node.id);
      for (const id of descendantIds(categories, node.id)) blocked.add(id);
    }
    return categories.filter((c) => !blocked.has(c.id));
  }, [categories, nodes]);
  const extra = (Object.keys(CATEGORY_KIND_LABEL) as FinanceCategoryKind[]).map(
    (kind) => ({
      value: `${ROOT}${kind}`,
      label: `Top level · ${CATEGORY_KIND_LABEL[kind]}`,
    }),
  );

  const parent = value.startsWith(ROOT)
    ? undefined
    : categories.find((c) => c.id === value);
  const nextKind = value.startsWith(ROOT)
    ? (value.slice(ROOT.length) as FinanceCategoryKind)
    : (parent?.kind ?? first?.kind ?? "expense");
  const unchanged = value === "" || value === current;
  const changesKind = nodes.some((c) => c.kind !== nextKind);

  const submit = () => {
    setError(null);
    startTransition(async () => {
      const result = await onMove(parent?.id ?? null, nextKind);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onOpenChange(false);
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        onOpenChange(next);
        if (!next) {
          setError(null);
          setValue(current);
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <div className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {several ? "Move categories" : `Move ${first?.name ?? ""}`}
            </DialogTitle>
            <DialogDescription>
              {several ? "They go" : "It goes"} with everything below{" "}
              {several ? "them" : "it"}. Pick a category to file it under, or a
              top level.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-1.5">
            <Label
              htmlFor={`${id}-to`}
              className="text-xs text-muted-foreground"
            >
              Move to
            </Label>
            <CategorySelect
              id={`${id}-to`}
              value={value}
              onValueChange={setValue}
              categories={options}
              extra={extra}
            />
            {changesKind ? (
              <p className="text-xs text-muted-foreground text-pretty">
                {several ? "They become" : "It becomes an"} {nextKind}{" "}
                {several ? "categories" : "category"}, with everything below{" "}
                {several ? "them" : "it"}.
              </p>
            ) : null}
          </div>

          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              loading={pending}
              disabled={unchanged}
              onClick={submit}
              className="gap-1.5"
            >
              <FolderInput />
              Move
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
