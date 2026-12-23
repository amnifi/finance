"use client";

import {
  Cloud,
  Laptop,
  Moon,
  Search,
  Sun,
  UserCog,
  UserRound,
  UsersRound,
  Wallet,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import * as React from "react";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { isSiteAdmin } from "@/lib/admin/roles";
import type { AppSlug } from "@/lib/app-slugs";
import { cn } from "@/lib/utils";

/** `role` is the signed-in user's `user.role`: the administration commands
 * are listed for site admins only, since those pages bounce everyone else.
 * `apps` is what they may open: the rest are left out, as those pages bounce
 * them too. */
export function CommandMenu({
  role,
  apps,
  families = true,
}: {
  role?: string | null;
  apps: AppSlug[];
  /** False while Families are off site-wide: only site admins get the item. */
  families?: boolean;
}) {
  const isAdmin = isSiteAdmin(role);
  const hasFinance = apps.includes("finance");
  const [open, setOpen] = React.useState(false);
  const router = useRouter();
  const { setTheme } = useTheme();

  React.useEffect(() => {
    // "G then F" jumps to Finance, as the palette's shortcut hint says.
    const GO_TO: Record<string, string> = hasFinance
      ? { f: "/app/finance" }
      : {};
    let goPressedAt = 0;

    const down = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((prev) => !prev);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog'], [role='grid']",
        )
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "g") {
        goPressedAt = e.timeStamp;
        return;
      }
      const href = GO_TO[key];
      if (href && goPressedAt && e.timeStamp - goPressedAt < 1000) {
        e.preventDefault();
        router.push(href);
      }
      goPressedAt = 0;
    };

    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [router, hasFinance]);

  const runCommand = React.useCallback((command: () => void) => {
    setOpen(false);
    command();
  }, []);

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title="Quick Navigation"
      description="Search apps, services, and commands…"
    >
      <Command label="Quick navigation">
        <CommandInput placeholder="Type a command or search…" />
        <CommandList>
          <CommandEmpty>No results found.</CommandEmpty>
          {hasFinance ? (
            <>
              <CommandGroup heading="Applications">
                <CommandItem
                  onSelect={() => runCommand(() => router.push("/app/finance"))}
                >
                  <Wallet className="mr-2 size-4 text-warning" />
                  <span>Finance</span>
                  <CommandShortcut>GF</CommandShortcut>
                </CommandItem>
              </CommandGroup>
              <CommandSeparator />
            </>
          ) : null}

          <CommandGroup
            heading={isAdmin ? "Administration & Account" : "Account"}
          >
            {isAdmin ? (
              <>
                <CommandItem
                  onSelect={() => runCommand(() => router.push("/app/admin"))}
                >
                  <UserCog className="mr-2 size-4 text-info" />
                  <span>User Management</span>
                </CommandItem>
                <CommandItem
                  onSelect={() =>
                    runCommand(() => router.push("/app/admin/connectors"))
                  }
                >
                  <Cloud className="mr-2 size-4 text-info" />
                  <span>Storage Connectors</span>
                </CommandItem>
              </>
            ) : null}
            <CommandItem
              onSelect={() => runCommand(() => router.push("/app/profile"))}
            >
              <UserRound className="mr-2 size-4 text-foreground" />
              <span>Profile Settings</span>
            </CommandItem>
            {families || isAdmin ? (
              <CommandItem
                onSelect={() =>
                  runCommand(() => router.push("/app/organization"))
                }
              >
                <UsersRound className="mr-2 size-4 text-foreground" />
                <span>Family</span>
              </CommandItem>
            ) : null}
          </CommandGroup>

          <CommandSeparator />

          <CommandGroup heading="Preferences">
            <CommandItem onSelect={() => runCommand(() => setTheme("light"))}>
              <Sun className="mr-2 size-4" />
              <span>Light Theme</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => setTheme("dark"))}>
              <Moon className="mr-2 size-4" />
              <span>Dark Theme</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => setTheme("system"))}>
              <Laptop className="mr-2 size-4" />
              <span>System Theme</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

export function CommandMenuTrigger({
  className,
  wide = false,
  variant = "default",
  collapsed = false,
}: {
  className?: string;
  /** Always show the label and shortcut, e.g. full width in the sidebar. */
  wide?: boolean;
  variant?: "default" | "sidebar";
  collapsed?: boolean;
}) {
  const [isMac, setIsMac] = React.useState(true);

  React.useEffect(() => {
    setIsMac(navigator.platform.toUpperCase().indexOf("MAC") >= 0);
  }, []);

  const handleClick = () => {
    // Dispatch Cmd+K synthetic keydown event
    const event = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
    });
    document.dispatchEvent(event);
  };

  const shortcut = isMac ? "⌘K" : "Ctrl+K";

  if (variant === "sidebar") {
    const button = (
      <button
        type="button"
        onClick={handleClick}
        aria-label="Open command palette"
        className={cn(
          "flex h-10 w-full items-center justify-start gap-2.5 whitespace-nowrap rounded-xl border border-border/60 bg-muted/60 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9",
          "group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-9 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0",
          className,
        )}
      >
        <Search className="size-4 shrink-0" />
        <span className="flex-1 text-left group-data-[collapsible=icon]:hidden">
          Search…
        </span>
        <Kbd className="border border-border/60 bg-background/80 font-mono text-[11px] text-muted-foreground shadow-none group-data-[collapsible=icon]:hidden">
          {shortcut}
        </Kbd>
      </button>
    );

    return (
      <Tooltip>
        <TooltipTrigger render={button} />
        <TooltipContent side="right" align="center" hidden={!collapsed}>
          <span>Search</span>
          <Kbd className="bg-background/15 font-mono text-[11px] text-background">
            {shortcut}
          </Kbd>
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label="Open command palette"
      className={cn(
        "flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-input/60 bg-muted/30 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9",
        className,
      )}
    >
      <Search className="size-3.5" />
      <span className={wide ? "flex-1 text-left" : "hidden sm:inline"}>
        Search…
      </span>
      <Kbd
        className={cn(
          "font-mono text-xs",
          wide ? "inline-flex" : "hidden sm:inline-flex",
        )}
      >
        {shortcut}
      </Kbd>
    </button>
  );
}
