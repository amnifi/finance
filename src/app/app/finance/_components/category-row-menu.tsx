"use client";

import {
  FolderInput,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ActionResult } from "@/lib/actions";
import type {
  FinanceCategory,
  FinanceCategoryKind,
} from "@/lib/db/schema/finance";
import type { CategoryUsage } from "@/lib/finance/queries";
import { CategoryDeleteDialog } from "./category-delete-dialog";
import { CategoryMoveDialog } from "./category-move-dialog";
import { CategoryDialog } from "./finance-dialogs";
import { IconButton } from "./icon-button";

type Action = "edit" | "add" | "move" | "delete";

const ITEM = "pointer-coarse:min-h-11 pointer-coarse:text-sm";

/**
 * Every action on a category behind one "⋯" button, so a row on a phone is a
 * grip, a chevron, a name, its need/want pill and this one control. The forms and dialogs live here,
 * outside the menu, and open once it has finished closing so focus lands in
 * them rather than back on the button.
 */
export function CategoryRowMenu({
  node,
  categories,
  usage,
  onMove,
}: {
  node: FinanceCategory;
  categories: FinanceCategory[];
  /** Its own usage, for the delete dialog. */
  usage: CategoryUsage | undefined;
  onMove: (
    parentId: string | null,
    kind: FinanceCategoryKind,
  ) => Promise<ActionResult>;
}) {
  const next = useRef<Action | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // The dialogs work out what a change touches, so a row mounts them only once
  // one has been asked for, and keeps them so the close animation can play.
  const [asked, setAsked] = useState({ move: false, delete: false });
  const nodes = useMemo(() => [node], [node]);
  const usages = useMemo(() => [usage], [usage]);

  const choose = (action: Action) => {
    next.current = action;
  };

  const run = () => {
    const action = next.current;
    next.current = null;
    if (action === "move") {
      setAsked((a) => ({ ...a, move: true }));
      setMoveOpen(true);
    } else if (action === "delete") {
      setAsked((a) => ({ ...a, delete: true }));
      setDeleteOpen(true);
    } else if (action) {
      document
        .querySelector<HTMLElement>(
          `[data-category-action="${action}-${node.id}"]`,
        )
        ?.click();
    }
  };

  return (
    <>
      <DropdownMenu
        onOpenChangeComplete={(open) => {
          if (!open) run();
        }}
      >
        <DropdownMenuTrigger
          render={
            <IconButton label={`Actions for ${node.name}`}>
              <MoreHorizontal />
            </IconButton>
          }
        />
        <DropdownMenuContent align="end" className="w-56 min-w-56">
          <DropdownMenuItem className={ITEM} onClick={() => choose("edit")}>
            <Pencil />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} onClick={() => choose("add")}>
            <Plus />
            Add subcategory
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} onClick={() => choose("move")}>
            <FolderInput />
            Move to…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            className={ITEM}
            onClick={() => choose("delete")}
          >
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Triggers for the two forms, clicked once the menu has closed. They
          sit right after the "⋯" button, so focus returns to its neighbourhood. */}
      <CategoryDialog
        category={node}
        categories={categories}
        trigger={
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            data-category-action={`edit-${node.id}`}
            className="sr-only"
          />
        }
      />
      <CategoryDialog
        categories={categories}
        parentId={node.id}
        kind={node.kind}
        trigger={
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            data-category-action={`add-${node.id}`}
            className="sr-only"
          />
        }
      />

      {asked.move ? (
        <CategoryMoveDialog
          nodes={nodes}
          categories={categories}
          open={moveOpen}
          onOpenChange={setMoveOpen}
          onMove={onMove}
        />
      ) : null}
      {asked.delete ? (
        <CategoryDeleteDialog
          nodes={nodes}
          categories={categories}
          usages={usages}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
        />
      ) : null}
    </>
  );
}
