"use client";

import { ArrowLeft, X } from "lucide-react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useId } from "react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { AppSwitcher } from "./app-switcher";
import { CommandMenuTrigger } from "./command-menu";
import { type NavGroup, type NavScope, navGroupsFor } from "./nav-config";
import { PendingLink } from "./nav-progress";
import { UserMenu, type UserMenuUser } from "./user-menu";

/**
 * Hover is a faint grey wash; the current page gets a soft lavender pill
 * with violet text, which slides between rows as the page changes.
 */
const navButtonClass = cn(
  "group/nav relative h-11 gap-3 rounded-xl px-2.5 text-sm font-medium text-sidebar-foreground/75 md:h-9",
  "group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0!",
  "hover:bg-muted/80 hover:text-sidebar-foreground active:bg-muted active:text-sidebar-foreground",
  "data-active:bg-transparent data-active:font-semibold data-active:text-sidebar-accent-foreground",
  "data-active:hover:bg-transparent data-active:hover:text-sidebar-accent-foreground",
  "[&>svg]:relative [&>svg]:z-10 [&>svg]:text-muted-foreground [&>svg]:transition-colors hover:[&>svg]:text-sidebar-foreground data-active:[&>svg]:text-sidebar-accent-foreground",
  "[&>span]:relative [&>span]:z-10",
);

/**
 * Desktop `Sidebar collapsible="icon"`. On mobile the same component renders
 * as a `Sheet` (see `ui/sidebar.tsx`), so this doubles as the "More" sheet
 * content — `BottomNav`'s More tab just opens it via `useSidebar().setOpenMobile`.
 *
 * Every scope (`hub`, `finance`) shares the exact same
 * anatomy: interactive workspace/app switcher + search in the header, scoped
 * nav groups in the body, and the user menu card in the footer.
 */
export function AppSidebar({
  user,
  scope = "hub",
}: {
  user: UserMenuUser;
  scope?: NavScope;
}) {
  const pathname = usePathname();
  const reduce = useReducedMotion();
  const indicatorId = useId();
  const { isMobile, state, setOpenMobile } = useSidebar();
  const isCollapsedDesktop = state === "collapsed" && !isMobile;

  // On a phone the sidebar is a sheet over the page: picking somewhere to go
  // closes it at once, rather than leaving it covering the page that opens.
  const closeOnMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  // Anything else that navigates from inside the sheet, such as the switcher
  // or user menu links, closes it once the new page is showing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on navigation.
  useEffect(() => {
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);

  const all = navGroupsFor(user.role, scope, user.families ?? true);
  // The hub's first group holds only the way back to Finance; it renders as
  // a "Go back" row at the top. A sub app's groups are all its own.
  const backItem = scope === "hub" ? all[0]?.items[0] : undefined;
  const groups = scope === "hub" ? all.slice(1) : all;

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="gap-2.5 px-3 pt-3.5 pb-3 group-data-[collapsible=icon]:px-2">
        <div className="flex items-center gap-1.5">
          <AppSwitcher
            user={user}
            scope={scope}
            variant="sidebar"
            collapsed={isCollapsedDesktop}
            className="min-w-0 flex-1"
          />
          {isMobile ? (
            <button
              type="button"
              onClick={() => setOpenMobile(false)}
              aria-label="Close menu"
              className="flex size-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>

        <CommandMenuTrigger variant="sidebar" collapsed={isCollapsedDesktop} />
      </SidebarHeader>

      <div
        aria-hidden="true"
        className="mx-3 h-px shrink-0 bg-sidebar-border/80 group-data-[collapsible=icon]:mx-2"
      />

      <SidebarContent className="gap-0 py-1.5">
        <nav aria-label="Main" className="contents">
          {backItem ? (
            <SidebarGroup className="px-3 pt-2 pb-1 group-data-[collapsible=icon]:px-2 group-data-[collapsible=icon]:py-1.5">
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    tooltip="Go back"
                    className={cn(
                      navButtonClass,
                      "group/back text-muted-foreground hover:text-sidebar-foreground",
                    )}
                    render={
                      <PendingLink
                        href={backItem.href}
                        onClick={closeOnMobile}
                      />
                    }
                  >
                    <ArrowLeft className="transition-transform group-hover/back:-translate-x-0.5 group-data-[collapsible=icon]:group-hover/back:translate-x-0" />
                    <span className="group-data-[collapsible=icon]:hidden">
                      Go back
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroup>
          ) : null}
          <LayoutGroup id={indicatorId}>
            {groups.map((group, index) => (
              <Fragment key={group.label}>
                {backItem || index > 0 ? (
                  <div
                    aria-hidden="true"
                    className="mx-auto my-1 hidden h-px w-5 shrink-0 bg-sidebar-border/80 group-data-[collapsible=icon]:block"
                  />
                ) : null}
                <NavSection
                  group={group}
                  pathname={pathname}
                  animate={!reduce}
                  onNavigate={closeOnMobile}
                />
              </Fragment>
            ))}
          </LayoutGroup>
        </nav>
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border/70 p-3 group-data-[collapsible=icon]:px-2 group-data-[collapsible=icon]:py-3">
        <UserMenu
          user={user}
          variant="sidebar"
          collapsed={isCollapsedDesktop}
          showName
        />
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}

function NavSection({
  group,
  pathname,
  animate,
  onNavigate,
}: {
  group: NavGroup;
  pathname: string;
  animate: boolean;
  /** Runs on a click, before the page changes; closes the phone sheet. */
  onNavigate: () => void;
}) {
  return (
    <SidebarGroup className="px-3 py-2 group-data-[collapsible=icon]:px-2 group-data-[collapsible=icon]:py-1.5">
      <SidebarGroupLabel className="h-6 px-2.5 text-[11px] font-semibold tracking-wider text-muted-foreground/75 uppercase">
        {group.label}
      </SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu className="gap-1">
          {group.items.map((item) => {
            const active = item.match(pathname);
            return (
              <SidebarMenuItem key={item.href}>
                <SidebarMenuButton
                  isActive={active}
                  tooltip={item.label}
                  className={navButtonClass}
                  render={
                    <PendingLink
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={onNavigate}
                    />
                  }
                >
                  {active ? (
                    <motion.div
                      aria-hidden="true"
                      layoutId="sidebar-active"
                      transition={
                        animate
                          ? { type: "spring", stiffness: 520, damping: 42 }
                          : { duration: 0 }
                      }
                      className="absolute inset-0 rounded-xl bg-sidebar-accent ring-1 ring-inset ring-sidebar-primary/15"
                    />
                  ) : null}
                  <item.icon />
                  <span className="group-data-[collapsible=icon]:hidden">
                    {item.label}
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
