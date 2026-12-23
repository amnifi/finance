import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache, ViewTransition } from "react";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { appsFor } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { familySharingState } from "@/lib/family/sharing";
import { AppSidebar } from "./app-sidebar";
import { BottomNav } from "./bottom-nav";
import { ImpersonationBanner } from "./impersonation-banner";
import type { NavScope } from "./nav-config";
import { NavProgressBar } from "./nav-progress";
import { TopBar } from "./top-bar";

/** One session lookup per request, however many layouts ask for it. */
export const getShellSession = cache(async () =>
  auth.api.getSession({ headers: await headers() }),
);

/**
 * The chrome around a page: desktop sidebar + mobile bottom tabs, top bar
 * with breadcrumbs, and the nav-progress strip. Rendered by the hub's layout
 * (profile, admin) and by each sub app's own layout, each passing its `scope` so the sidebar
 * and bottom tabs show only that app's navigation.
 */
export async function AppShell({
  scope,
  children,
}: {
  scope: NavScope;
  children: React.ReactNode;
}) {
  const session = await getShellSession();
  if (!session?.user) redirect("/login");

  const cookieStore = await cookies();
  const defaultOpen = cookieStore.get("sidebar_state")?.value !== "false";

  const { name, email, image, role } = session.user;
  const [apps, state] = await Promise.all([
    appsFor(session.user),
    familySharingState(null),
  ]);
  const user = { name, email, image, role, apps, families: state.site };

  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <a
        href="#main-content"
        className="sr-only rounded-xl bg-card px-4 py-2.5 text-sm font-semibold text-foreground shadow-lift focus-visible:not-sr-only focus-visible:fixed focus-visible:top-[calc(0.75rem+env(safe-area-inset-top))] focus-visible:left-3 focus-visible:z-50 focus-visible:ring-3 focus-visible:ring-ring/40"
      >
        Skip to main content
      </a>
      <AppSidebar user={user} scope={scope} />
      {/* min-w-0: a wide child (the transactions sheet) scrolls inside its own
          frame instead of pushing the page past the viewport beside the sidebar. */}
      <SidebarInset className="min-w-0">
        {session.session.impersonatedBy ? (
          <ImpersonationBanner name={name || email} />
        ) : null}
        <TopBar user={user} scope={scope} />
        <NavProgressBar />
        <main
          id="main-content"
          className="pb-safe-nav flex-1 px-4 pt-6 sm:px-6 sm:pt-8 md:pb-10"
        >
          <ViewTransition default="none" enter="fade">
            {children}
          </ViewTransition>
        </main>
        <BottomNav scope={scope} />
      </SidebarInset>
    </SidebarProvider>
  );
}
