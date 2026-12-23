"use client";

import { type LucideIcon, MoreHorizontal } from "lucide-react";
import { useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InlineAlert } from "@/components/ui/inline-alert";
import { toast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/actions";

export type RowAction = {
  key: string;
  label: string;
  icon: LucideIcon;
  tone: Tone;
  /** Destructive items are separated and the confirm button turns red. */
  destructive?: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  success: string;
  run: () => Promise<ActionResult>;
};

const ITEM_CLASS = "min-h-11 cursor-pointer gap-3 sm:min-h-9";

/**
 * A "..." menu whose every item opens a confirm dialog first. The menu only
 * opens things: the dialog is a sibling, since one mounted inside a menu item
 * unmounts with the menu the moment it is clicked.
 */
export function RowActions({
  label,
  heading,
  actions,
}: {
  /** Accessible name, e.g. the person's name. */
  label: string;
  heading: string;
  actions: RowAction[];
}) {
  const [confirm, setConfirm] = useState<RowAction | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (actions.length === 0) return null;

  const safe = actions.filter((action) => !action.destructive);
  const risky = actions.filter((action) => action.destructive);

  function run(action: RowAction) {
    setError(null);
    startTransition(async () => {
      const result = await action.run();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setConfirm(null);
      toast.add({ type: "success", title: action.success });
    });
  }

  function item(action: RowAction) {
    return (
      <DropdownMenuItem
        key={action.key}
        variant={action.destructive ? "destructive" : undefined}
        className={ITEM_CLASS}
        onClick={() => {
          setError(null);
          setConfirm(action);
        }}
      >
        <IconTile icon={action.icon} tone={action.tone} size="xs" />
        <span className="flex-1">{action.label}</span>
      </DropdownMenuItem>
    );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="size-11 shrink-0 sm:size-9"
              aria-label={`Actions for ${label}`}
            />
          }
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6} className="w-60 p-1.5">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="truncate text-xs text-muted-foreground">
              {heading}
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator className="my-1" />
          {safe.map(item)}
          {safe.length > 0 && risky.length > 0 ? (
            <DropdownMenuSeparator className="my-1" />
          ) : null}
          {risky.map(item)}
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(next) => {
          if (pending) return;
          if (!next) {
            setConfirm(null);
            setError(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={confirm?.destructive ? "destructive" : "default"}
              disabled={pending}
              onClick={() => {
                if (confirm) run(confirm);
              }}
            >
              {pending ? "Working…" : confirm?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
