import { ThemeToggle } from "@/components/theme-toggle";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { AppSwitcher } from "./app-switcher";
import { Breadcrumbs } from "./breadcrumbs";
import { CommandMenu, CommandMenuTrigger } from "./command-menu";
import type { NavScope } from "./nav-config";
import { UserMenu, type UserMenuUser } from "./user-menu";

/** SidebarInset's top bar: sidebar trigger (md+), app switcher / breadcrumbs,
 * command search, theme toggle, and a user menu on mobile only.
 * `NavProgressBar` renders as its own sibling right below. */
export function TopBar({
  user,
  scope = "hub",
}: {
  user: UserMenuUser;
  scope?: NavScope;
}) {
  return (
    <>
      <CommandMenu role={user.role} apps={user.apps} families={user.families} />
      <div className="sticky top-0 z-30 box-content flex h-14 items-center justify-between gap-2.5 bg-background/85 px-3 backdrop-blur-md supports-[backdrop-filter]:bg-background/70 sm:gap-3 sm:px-6 pt-[env(safe-area-inset-top)] md:h-16">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <SidebarTrigger className="hidden md:flex" />
          <AppSwitcher user={user} scope={scope} className="shrink-0" />
          <div className="hidden min-w-0 lg:block">
            <Breadcrumbs />
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <CommandMenuTrigger className="md:hidden" />
          <ThemeToggle />
          <div className="md:hidden">
            <UserMenu user={user} />
          </div>
        </div>
      </div>
    </>
  );
}
