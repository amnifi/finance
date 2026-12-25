"use client";

import {
  ChevronDown,
  ChevronsUpDown,
  KeyRound,
  LogOut,
  ShieldCheck,
  UserCog,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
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
import { toast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { isSiteAdmin } from "@/lib/admin/roles";
import { identifyForAnalytics } from "@/lib/analytics-identify";
import type { AppSlug } from "@/lib/app-slugs";
import { authClient } from "@/lib/auth-client";
import { initials } from "@/lib/initials";
import { cn } from "@/lib/utils";

// The service worker keeps visited pages so they open offline, and those pages
// hold this user's data. Drop them on sign-out so the next person on a shared
// device can't read them offline. The precache holds only build assets and the
// offline page, so it stays.
async function clearPageCaches() {
  if (!("caches" in window)) return;
  try {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => !name.includes("precache"))
        .map((name) => caches.delete(name)),
    );
  } catch {
    // Storage blocked or unavailable: nothing was cached either.
  }
}

export type UserMenuUser = {
  name: string;
  email: string;
  image?: string | null;
  role?: string | null;
  /** The apps this user may open, for the switcher and command menu. */
  apps: AppSlug[];
  /** Whether Families are on site-wide; false hides the Family item from
   * non-admins. Left out, it reads as on. */
  families?: boolean;
};

export function UserMenu({
  user,
  className,
  showName = false,
  variant = "default",
  collapsed = false,
}: {
  user: UserMenuUser;
  /** Show the name and role at every width, as the sidebar footer does;
   * otherwise they appear from `lg` up. */
  showName?: boolean;
  variant?: "default" | "sidebar";
  collapsed?: boolean;
  /** Width of the trigger: sized to its content by default; the sidebar
   * footer passes `w-full`. */
  className?: string;
}) {
  const router = useRouter();
  const [signingOut, startTransition] = useTransition();

  function handleSignOut() {
    startTransition(async () => {
      const { error } = await authClient.signOut();
      if (error) {
        toast.add({
          type: "error",
          title: "Couldn't sign out. Try again.",
        });
        return;
      }
      identifyForAnalytics(null);
      await clearPageCaches();
      router.push("/login");
      router.refresh();
    });
  }

  const role =
    user.role?.toLowerCase() === "admin" ? "Admin" : (user.role ?? "Member");
  const isSidebar = variant === "sidebar";

  const avatar = (size: string) => (
    <span className="relative shrink-0 rounded-full">
      <Avatar
        className={cn(
          size,
          isSidebar
            ? "ring-1 ring-border/70 group-data-[collapsible=icon]:size-8"
            : "ring-2 ring-card group-data-[collapsible=icon]:size-7",
        )}
      >
        {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
        <AvatarFallback className="bg-accent text-xs font-bold text-accent-foreground">
          {initials(user.name, user.email)}
        </AvatarFallback>
      </Avatar>
      <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-success ring-2 ring-sidebar" />
    </span>
  );

  const trigger = (
    <DropdownMenuTrigger
      render={
        <Button
          variant="ghost"
          className={cn(
            isSidebar
              ? "h-auto min-h-11 w-full max-w-none justify-start gap-2.5 rounded-xl border border-sidebar-border/80 bg-muted/40 px-2.5 py-2 hover:bg-muted/80 group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-9 group-data-[collapsible=icon]:min-h-9 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:p-0"
              : "h-auto max-w-56 justify-start gap-2 rounded-full py-1 pr-1.5 pl-1.5 sm:pr-3 group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:p-0",
            className,
          )}
          aria-label="Open user menu"
        />
      }
    >
      {avatar("size-8")}
      <span
        className={cn(
          "min-w-0 flex-1 text-left group-data-[collapsible=icon]:hidden",
          showName || isSidebar ? "block" : "hidden lg:block",
        )}
      >
        <span className="block truncate text-xs font-semibold leading-tight text-foreground">
          {user.name}
        </span>
        <span className="block truncate text-[11px] leading-tight text-muted-foreground">
          {role}
        </span>
      </span>
      {isSidebar ? (
        <ChevronsUpDown
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground/70 group-data-[collapsible=icon]:hidden"
        />
      ) : (
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "ml-1 size-3.5 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden",
            showName ? "block" : "hidden sm:block",
          )}
        />
      )}
    </DropdownMenuTrigger>
  );

  return (
    <DropdownMenu>
      {isSidebar ? (
        <Tooltip>
          <TooltipTrigger render={trigger} />
          <TooltipContent side="right" align="center" hidden={!collapsed}>
            {user.name}
          </TooltipContent>
        </Tooltip>
      ) : (
        trigger
      )}
      <DropdownMenuContent
        side={isSidebar ? (collapsed ? "right" : "top") : "bottom"}
        align={isSidebar ? (collapsed ? "end" : "start") : "end"}
        sideOffset={8}
        className="w-72 rounded-2xl bg-popover p-1.5 shadow-lift"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="p-0">
            <div className="flex items-center gap-3 rounded-xl bg-accent/60 p-3">
              <Avatar className="size-10">
                {user.image ? (
                  <AvatarImage src={user.image} alt={user.name} />
                ) : null}
                <AvatarFallback className="bg-primary/10 text-xs font-bold text-primary">
                  {initials(user.name, user.email)}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">
                  {user.name}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {user.email}
                </p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                <ShieldCheck className="size-3" />
                {role}
              </span>
            </div>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuGroup className="py-1">
          <DropdownMenuItem
            render={<Link href="/app/profile" />}
            className="min-h-11 cursor-pointer gap-3 rounded-xl md:min-h-9"
          >
            <IconTile icon={UserRound} tone="violet" size="xs" />
            <span className="flex-1">Profile & preferences</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<Link href="/app/profile?tab=security" />}
            className="min-h-11 cursor-pointer gap-3 rounded-xl md:min-h-9"
          >
            <IconTile icon={KeyRound} tone="indigo" size="xs" />
            <span className="flex-1">Password & sessions</span>
          </DropdownMenuItem>
          {/* Finance's sidebar has no admin group, so this is an admin's
           * way into site administration from there. */}
          {isSiteAdmin(user.role) ? (
            <DropdownMenuItem
              render={<Link href="/app/admin" />}
              className="min-h-11 cursor-pointer gap-3 rounded-xl md:min-h-9"
            >
              <IconTile icon={UserCog} tone="amber" size="xs" />
              <span className="flex-1">Site administration</span>
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuGroup>
        <DropdownMenuSeparator className="my-1" />
        <DropdownMenuItem
          variant="destructive"
          disabled={signingOut}
          onClick={handleSignOut}
          className="min-h-11 cursor-pointer gap-3 rounded-xl md:min-h-9"
        >
          <IconTile icon={LogOut} tone="rose" size="xs" />
          {signingOut ? "Signing out…" : "Log out"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
