import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { InlineAlert } from "@/components/ui/inline-alert";
import { auth } from "@/lib/auth";
import { turnstileSiteKey } from "@/lib/security/turnstile";
import { googleSignInConfigured } from "@/lib/settings/signup";
import { getSignupSettings } from "@/lib/settings/store";
import { authErrorMessage } from "../login/auth-errors";
import { AuthShell } from "../login/auth-shell";
import { PolicyLinks } from "../login/policy-links";
import { SignupForm } from "./signup-form";

export const metadata: Metadata = {
  title: "Create an account",
};

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 items-center font-semibold text-foreground underline-offset-4 hover:underline";

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [session, params, signup] = await Promise.all([
    auth.api.getSession({ headers: await headers() }),
    searchParams,
    getSignupSettings(),
  ]);
  if (session) redirect("/app/finance");

  return (
    <AuthShell label="Create an account">
      {signup.enabled ? (
        <SignupForm
          googleEnabled={googleSignInConfigured(process.env)}
          turnstileSiteKey={turnstileSiteKey()}
          initialError={authErrorMessage(
            typeof params.error === "string" ? params.error : undefined,
          )}
        />
      ) : (
        <div className="space-y-4">
          <h2 className="text-2xl font-bold tracking-tight text-balance text-foreground">
            Sign-up is closed
          </h2>
          <InlineAlert tone="info">
            New accounts on this install are created by an administrator. Ask
            one to add you, then sign in.
          </InlineAlert>
        </div>
      )}
      <p className="mt-6 text-center text-sm text-pretty text-muted-foreground">
        Already have an account?{" "}
        <Link href="/login" className={LINK_CLASS}>
          Sign in
        </Link>
      </p>
      <PolicyLinks />
    </AuthShell>
  );
}
