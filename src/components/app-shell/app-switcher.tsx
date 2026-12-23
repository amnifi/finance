"use client";

import {
  Check,
  ChevronDown,
  ChevronsUpDown,
  Shield,
  User,
  UsersRound,
  Wallet,
} from "lucide-react";
import { usePathname } from "next/navigation";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { FinanceMark } from "@/components/hub/logo";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { isSiteAdmin } from "@/lib/admin/roles";
import { subApps } from "@/lib/apps";
import { cn } from "@/lib/utils";
import type { NavScope } from "./nav-config";
import { PendingLink } from "./nav-progress";
import type { UserMenuUser } from "./user-menu";

export function AppSwitcher({
  user,
  scope = "hub",
  variant = "topbar",
  collapsed = false,
  className,
}: {
  user: UserMenuUser;
  scope?: NavScope;
  /** `topbar` renders the compact pill in the page header; `sidebar` renders
   * the full-width workspace header inside `AppSidebar` (collapsing to an icon
   * tile in `icon` mode). */
  variant?: "topbar" | "sidebar";
  collapsed?: boolean;
  className?: string;
}) {
  const pathname = usePathname();
  const isAdmin = isSiteAdmin(user.role);

  const currentApp = subApps.find((app) => app.slug === scope);
  const isProfile = pathname.startsWith("/app/profile");
  const isAdminPage = pathname.startsWith("/app/admin");
  const isFamily = pathname.startsWith("/app/organization");

  let currentTitle = "Finance";
  let currentIcon = Wallet;
  let currentTone: Tone = "brand";

  if (currentApp) {
    currentTitle = currentApp.name;
    currentIcon = currentApp.icon;
    currentTone = currentApp.tone;
  } else if (isAdminPage) {
    currentTitle = "Administration";
    currentIcon = Shield;
    currentTone = "indigo";
  } else if (isProfile) {
    currentTitle = "My Profile";
    currentIcon = User;
    currentTone = "slate";
  } else if (isFamily) {
    currentTitle = "Family";
    currentIcon = UsersRound;
    currentTone = "brand";
  }

  const Icon = currentIcon;
  const sidebarTitle = currentApp ? currentApp.name : "Finance";
  // The mark already says Finance, so the line under it names where you are.
  const sidebarSubtitle = currentApp
    ? "Money, bills and cards"
    : currentTitle === "Finance"
      ? "Account"
      : currentTitle;

  const trigger =
    variant === "sidebar" ? (
      <DropdownMenuTrigger
        aria-label={`Switch app (${sidebarTitle})`}
        className={cn(
          "flex h-auto min-h-11 w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          "group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-9 group-data-[collapsible=icon]:min-h-9 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0",
          className,
        )}
      >
        <FinanceMark size={36} />
        <span className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
          <span
            translate="no"
            className="block truncate text-sm font-bold tracking-tight text-foreground"
          >
            {sidebarTitle}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {sidebarSubtitle}
          </span>
        </span>
        <ChevronsUpDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground/70 group-data-[collapsible=icon]:hidden"
        />
      </DropdownMenuTrigger>
    ) : (
      <DropdownMenuTrigger
        className={cn(
          "flex h-11 items-center gap-2 rounded-xl border border-border/70 bg-card px-2.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9",
          className,
        )}
      >
        {currentApp ? (
          <FinanceMark size={28} />
        ) : (
          <IconTile icon={Icon} tone={currentTone} variant="soft" size="xs" />
        )}
        <span className="max-w-[120px] truncate sm:max-w-[180px]">
          {currentTitle}
        </span>
        <ChevronDown className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
    );

  return (
    <DropdownMenu>
      {variant === "sidebar" ? (
        <Tooltip>
          <TooltipTrigger render={trigger} />
          <TooltipContent side="right" align="center" hidden={!collapsed}>
            {sidebarTitle}
          </TooltipContent>
        </Tooltip>
      ) : (
        trigger
      )}

      <DropdownMenuContent
        align="start"
        sideOffset={6}
        className="w-64 rounded-2xl bg-popover p-1.5 shadow-lift"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs font-semibold text-muted-foreground">
            Applications
          </DropdownMenuLabel>
          {subApps
            .filter((app) => user.apps.includes(app.slug))
            .map((app) => {
              const isActive = scope === app.slug;
              return (
                <DropdownMenuItem
                  aria-current={isActive ? "page" : undefined}
                  key={app.slug}
                  render={
                    <PendingLink
                      href={`/app/${app.slug}`}
                      className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl md:min-h-9"
                    />
                  }
                >
                  <div className="flex items-center gap-2.5">
                    <FinanceMark size={28} />
                    <div className="flex flex-col text-left">
                      <span className="font-semibold">{app.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {app.category ?? "Module"}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {app.badge ? (
                      <StatusPill tone={app.tone}>{app.badge}</StatusPill>
                    ) : null}
                    {isActive ? (
                      <Check className="size-4 text-primary" />
                    ) : null}
                  </div>
                </DropdownMenuItem>
              );
            })}
        </DropdownMenuGroup>

        <DropdownMenuSeparator className="my-1.5" />

        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs font-semibold text-muted-foreground">
            Settings & Management
          </DropdownMenuLabel>
          {isAdmin ? (
            <DropdownMenuItem
              aria-current={isAdminPage ? "page" : undefined}
              render={
                <PendingLink
                  href="/app/admin"
                  className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl md:min-h-9"
                />
              }
            >
              <div className="flex items-center gap-2.5">
                <IconTile
                  icon={Shield}
                  tone="indigo"
                  size="xs"
                  variant="solid"
                />
                <span className="font-medium">Administration</span>
              </div>
              {isAdminPage ? <Check className="size-4 text-primary" /> : null}
            </DropdownMenuItem>
          ) : null}

          <DropdownMenuItem
            aria-current={isProfile ? "page" : undefined}
            render={
              <PendingLink
                href="/app/profile"
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl md:min-h-9"
              />
            }
          >
            <div className="flex items-center gap-2.5">
              <IconTile icon={User} tone="slate" size="xs" variant="solid" />
              <span className="font-medium">Profile & Account</span>
            </div>
            {isProfile ? <Check className="size-4 text-primary" /> : null}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
