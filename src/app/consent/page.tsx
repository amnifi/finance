import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { Lock } from "lucide-react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { FinanceLogo } from "@/components/hub/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { InlineAlert } from "@/components/ui/inline-alert";
import { auth } from "@/lib/auth";
import { scopeLabel } from "@/lib/oauth-scopes";
import { ConsentForm } from "./consent-form";

/**
 * Where the `mcp()` plugin sends a signed-in user before an MCP client gets
 * its first token. The query is the provider's own signed copy of the
 * authorization request, so anything shown here comes from it and is
 * rejected if the signature or expiry fails.
 */
export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) redirect("/login");

  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of [value ?? []].flat()) query.append(key, item);
  }

  const { secret } = await auth.$context;
  const valid = await verifyOAuthQueryParams(query.toString(), secret);
  const clientId = query.get("client_id");
  const client =
    valid && clientId
      ? await auth.api
          .getOAuthClientPublic({
            query: { client_id: clientId },
            headers: requestHeaders,
          })
          .catch(() => null)
      : null;

  const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
  let redirectHost: string | null = null;
  try {
    redirectHost = new URL(query.get("redirect_uri") ?? "").host || null;
  } catch {}

  let clientIdHost: string | null = null;
  try {
    const id = new URL(clientId ?? "");
    if (id.protocol === "https:") clientIdHost = id.host;
  } catch {}

  return (
    <div className="flex min-h-dvh flex-col px-4 pt-4 pb-6 sm:px-8">
      <div className="flex items-center justify-between">
        <FinanceLogo size={34} />
        <ThemeToggle />
      </div>

      <main className="flex flex-1 items-center justify-center py-8">
        <div className="surface w-full max-w-md rounded-3xl p-6 shadow-lift sm:p-8">
          {session.session.impersonatedBy ? (
            <>
              <h1 className="sr-only">Authorization request</h1>
              <InlineAlert tone="error">
                Apps can't be connected while impersonating someone. Stop
                impersonating first.
              </InlineAlert>
            </>
          ) : client ? (
            <ConsentForm
              clientName={client.client_name ?? clientId ?? "An application"}
              clientIdHost={clientIdHost}
              redirectHost={redirectHost}
              accountEmail={session.user.email}
              scopes={scopes.map((scope) => ({
                scope,
                label: scopeLabel(scope),
              }))}
            />
          ) : (
            <>
              <h1 className="sr-only">Authorization request</h1>
              <InlineAlert tone="error">
                This authorization request is invalid or has expired. Start the
                connection again from your MCP client.
              </InlineAlert>
            </>
          )}
        </div>
      </main>

      <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="size-3.5 text-emerald-500" />
        You can revoke access at any time
      </p>
    </div>
  );
}
