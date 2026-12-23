import { redirect } from "next/navigation";
import { getShellSession } from "@/components/app-shell/app-shell";
import {
  CommandMenu,
  CommandMenuTrigger,
} from "@/components/app-shell/command-menu";
import { ImpersonationBanner } from "@/components/app-shell/impersonation-banner";
import {
  NavProgressBar,
  PendingLink,
} from "@/components/app-shell/nav-progress";
import { UserMenu } from "@/components/app-shell/user-menu";
import { FinanceLogo } from "@/components/hub/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { appsFor } from "@/lib/app-access";
import { familySharingState } from "@/lib/family/sharing";

/**
 * Chrome for `/app`, the no-access landing: a top bar with global search,
 * logo, theme toggle, and user menu.
 */
export default async function LauncherLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getShellSession();
  if (!session?.user) redirect("/login");

  const { name, email, image, role } = session.user;
  const [apps, state] = await Promise.all([
    appsFor(session.user),
    familySharingState(null),
  ]);
  const user = { name, email, image, role, apps, families: state.site };

  return (
    <div className="relative flex min-h-svh flex-col bg-background selection:bg-primary/20">
      <a
        href="#main-content"
        className="sr-only rounded-xl bg-card px-4 py-2.5 text-sm font-semibold text-foreground shadow-lift focus-visible:not-sr-only focus-visible:fixed focus-visible:top-[calc(0.75rem+env(safe-area-inset-top))] focus-visible:left-3 focus-visible:z-50 focus-visible:ring-3 focus-visible:ring-ring/40"
      >
        Skip to main content
      </a>
      <CommandMenu role={user.role} apps={user.apps} families={user.families} />
      {session.session.impersonatedBy ? (
        <ImpersonationBanner name={name || email} />
      ) : null}

      <header className="sticky top-0 z-30 border-b border-border/80 bg-card pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <PendingLink
            href="/app"
            className="flex min-h-11 items-center gap-2.5 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
          >
            <FinanceLogo size={28} showText={false} />
            <span
              translate="no"
              className="text-sm font-bold tracking-tight text-foreground"
            >
              Finance
            </span>
          </PendingLink>

          <div className="flex items-center gap-2 sm:gap-3">
            <CommandMenuTrigger />
            <ThemeToggle />
            <UserMenu user={user} />
          </div>
        </div>
        <NavProgressBar />
      </header>

      <main
        id="main-content"
        className="mx-auto w-full max-w-6xl flex-1 px-4 pt-4 pb-8 sm:px-6 sm:pt-6 md:pb-10"
      >
        {children}
      </main>
    </div>
  );
}
