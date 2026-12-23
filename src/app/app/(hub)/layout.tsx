import { AppShell } from "@/components/app-shell/app-shell";

/** Shell for the pages that belong to no sub app: profile and site
 * administration. `/app` itself, the no-access landing, has its own
 * sidebar-less layout in `(launcher)/`. */
export default function HubLayout({ children }: { children: React.ReactNode }) {
  return <AppShell scope="hub">{children}</AppShell>;
}
