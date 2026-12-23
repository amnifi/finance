import { Lock } from "lucide-react";
import { redirect } from "next/navigation";
import { getShellSession } from "@/components/app-shell/app-shell";
import { EmptyState } from "@/components/brand/primitives";
import { hasApp } from "@/lib/app-access";

export const dynamic = "force-dynamic";

/**
 * `/app` is no longer a launcher: Finance is the only app, so anyone who has
 * it goes straight there. What remains is the landing for an account a site
 * admin has not given Finance yet — Finance's own pages send such a user
 * here, so this must not redirect back to them.
 */
export default async function AppIndexPage() {
  const session = await getShellSession();
  if (!session?.user) redirect("/login");
  if (await hasApp(session.user, "finance")) redirect("/app/finance");

  return (
    <div className="flex min-h-[60svh] items-center justify-center">
      <EmptyState
        icon={Lock}
        tone="slate"
        headingLevel={1}
        title="No access to Finance yet"
        description="Your account is signed in but doesn't have Finance turned on. Ask a site admin to give you access."
      />
    </div>
  );
}
