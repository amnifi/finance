import { redirect } from "next/navigation";
import { getShellSession } from "@/components/app-shell/app-shell";
import { NavProgressProvider } from "@/components/app-shell/nav-progress";

/**
 * Gate for every authenticated route. Holds no chrome of its own: `/app`
 * (`(launcher)/`, which redirects to Finance or says access is missing) has
 * just a top bar, while profile/admin
 * (`(hub)/layout.tsx`) and each sub app (`<slug>/layout.tsx`) render their
 * own `AppShell`, so each gets a sidebar and bottom tabs scoped to itself.
 */
export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const session = await getShellSession();
  if (!session?.user) redirect("/login");

  return <NavProgressProvider>{children}</NavProgressProvider>;
}
