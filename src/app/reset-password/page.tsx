import type { Metadata } from "next";
import Link from "next/link";
import { FinanceLogo } from "@/components/hub/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { InlineAlert } from "@/components/ui/inline-alert";
import { ResetForm } from "./reset-form";

export const metadata: Metadata = { title: "Set your password" };

/**
 * Where the emailed set-password link lands. The auth server has already
 * checked the token and redirected here with `?token=`, or with
 * `?error=INVALID_TOKEN` when it was missing, expired or used.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : null;

  return (
    <div className="flex min-h-dvh flex-1 flex-col bg-background">
      <header className="flex items-center justify-between p-4 sm:px-8">
        <FinanceLogo size={30} />
        <ThemeToggle />
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-10 sm:px-8">
        <section
          aria-label="Set your password"
          className="w-full max-w-md rounded-2xl bg-card p-6 shadow-lift sm:p-8"
        >
          {token ? (
            <ResetForm token={token} />
          ) : (
            <div className="space-y-4">
              <InlineAlert tone="error" title="This link can't be used">
                It has expired, was already used, or is incomplete. Ask whoever
                set up your login to send a new one.
              </InlineAlert>
              <Link
                href="/login"
                className="block text-center text-sm font-medium text-primary"
              >
                Back to sign in
              </Link>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
