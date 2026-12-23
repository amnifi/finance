"use client";

import { type LucideIcon, MoreHorizontal } from "lucide-react";
import { Fragment, useId, useRef } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "./icon-button";

export type MenuAction = {
  key: string;
  label: string;
  icon: LucideIcon;
  destructive?: boolean;
  disabled?: boolean;
  /** The dialog the item opens, handed the trigger it should render. */
  dialog: (trigger: React.ReactElement) => React.ReactNode;
};

const ITEM = "pointer-coarse:min-h-11 pointer-coarse:text-sm";

/**
 * A row's actions behind one "⋯" button, so a list shows its figures rather
 * than a strip of icons under every row. Each dialog keeps its own hidden
 * trigger outside the menu and is opened once the menu has finished closing,
 * so focus lands in the dialog rather than back on the button.
 */
export function ActionMenu({
  label,
  actions,
  trigger,
}: {
  /** Names the button for screen readers, e.g. "Actions for HDFC Savings". */
  label: string;
  actions: MenuAction[];
  /** Replaces the "⋯" icon button, e.g. with a labelled "Add" button. */
  trigger?: React.ReactElement;
}) {
  const id = useId();
  const next = useRef<string | null>(null);
  const visibleTrigger = useRef<HTMLButtonElement | null>(null);
  const selector = (key: string) => `[data-menu-action="${id}-${key}"]`;

  const run = () => {
    const key = next.current;
    next.current = null;
    if (key) document.querySelector<HTMLElement>(selector(key))?.click();
  };

  return (
    <>
      <DropdownMenu
        onOpenChangeComplete={(open) => {
          if (!open) run();
        }}
      >
        <DropdownMenuTrigger
          ref={visibleTrigger}
          render={
            trigger ?? (
              <IconButton label={label}>
                <MoreHorizontal />
              </IconButton>
            )
          }
        />
        <DropdownMenuContent align="end" className="w-56 min-w-56">
          {actions.map((action, index) => {
            const Icon = action.icon;
            const firstDestructive =
              action.destructive &&
              index > 0 &&
              !actions[index - 1]?.destructive;
            return (
              <Fragment key={action.key}>
                {firstDestructive ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  className={ITEM}
                  variant={action.destructive ? "destructive" : undefined}
                  disabled={action.disabled}
                  onClick={() => {
                    next.current = action.key;
                  }}
                >
                  <Icon />
                  {action.label}
                </DropdownMenuItem>
              </Fragment>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      {actions.map((action) => (
        <Fragment key={action.key}>
          {action.dialog(
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              data-menu-action={`${id}-${action.key}`}
              className="sr-only"
              // A closing dialog hands focus back to the trigger that opened
              // it, which is this hidden button. Pass it on to the visible
              // menu button, keeping the ring when the dialog was closed from
              // the keyboard.
              onFocus={(event) => {
                const keyboard = event.currentTarget.matches(":focus-visible");
                visibleTrigger.current?.focus({
                  preventScroll: true,
                  focusVisible: keyboard,
                } as FocusOptions);
              }}
            />,
          )}
        </Fragment>
      ))}
    </>
  );
}
