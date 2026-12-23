import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { turnstileSiteKey } from "@/lib/security/turnstile";
import { googleSignInConfigured } from "@/lib/settings/signup";
import { getSignupSettings } from "@/lib/settings/store";
import { authErrorMessage } from "./auth-errors";
import { AuthShell } from "./auth-shell";
import { ClearCaches } from "./clear-caches";
import { LoginForm } from "./login-form";
import { PolicyLinks } from "./policy-links";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [session, params, signup] = await Promise.all([
    auth.api.getSession({ headers: await headers() }),
    searchParams,
    getSignupSettings(),
  ]);

  // An MCP client sent here with prompt=login wants a fresh sign-in even
  // when a session exists; its query carries the provider's signature.
  if (session && !params.sig) {
    redirect("/app/finance");
  }

  return (
    <AuthShell label="Sign in">
      <ClearCaches />
      <LoginForm
        turnstileSiteKey={turnstileSiteKey()}
        googleEnabled={googleSignInConfigured(process.env)}
        initialError={authErrorMessage(
          typeof params.error === "string" ? params.error : undefined,
        )}
      />
      {signup.enabled ? (
        <p className="mt-6 text-center text-sm text-pretty text-muted-foreground">
          New here?{" "}
          <Link
            href="/signup"
            className="inline-flex min-h-11 items-center font-semibold text-foreground underline-offset-4 hover:underline"
          >
            Create an account
          </Link>
        </p>
      ) : (
        <p className="mt-6 text-center text-xs text-pretty text-muted-foreground">
          Accounts are created by an administrator.
        </p>
      )}
      <PolicyLinks />
    </AuthShell>
  );
}
