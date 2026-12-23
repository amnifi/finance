import { redirect } from "next/navigation";
import { AppShell, getShellSession } from "@/components/app-shell/app-shell";
import { hasApp } from "@/lib/app-access";
import { familyIdOf } from "@/lib/family/access";
import { familySharingState, sharingOffMessage } from "@/lib/family/sharing";
import { BookSwitcher } from "./_components/book-switcher";

/**
 * Segment layout for Finance: its own shell, scoped to the module's nav.
 * Without the Finance app the segment bounces to `/app`'s no-access page; the server
 * actions and routes re-check on their own, since they are reachable
 * without rendering this.
 */
export default async function FinanceLayout({
  children,
}: LayoutProps<"/app/finance">) {
  const session = await getShellSession();
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  // The switcher is for people in a family; everyone else sees Finance as
  // before. Each Family page checks membership again for itself.
  const familyId = await familyIdOf(session.user.id);
  // With Family sharing off the switcher goes and a line says why; marks and
  // sharing choices are kept, and everything new is Personal.
  const state = familyId ? await familySharingState(familyId) : null;
  return (
    <AppShell scope="finance">
      {state?.enabled ? <BookSwitcher /> : null}
      {state && !state.enabled ? (
        <p className="mb-4 text-xs text-pretty text-muted-foreground sm:mb-6">
          {sharingOffMessage(state)} New spending is Personal until sharing is
          back on.
        </p>
      ) : null}
      {children}
    </AppShell>
  );
}
