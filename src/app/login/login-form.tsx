"use client";

import { ArrowRight, Eye, EyeOff, KeyRound, Mail } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Turnstile, type TurnstileHandle } from "@/components/turnstile";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { GoogleButton, OrDivider } from "./google-button";

// Hoisted so React skips it on the re-render every keystroke causes.
const HEADING = (
  <div className="space-y-1.5">
    <h2 className="text-2xl font-bold tracking-tight text-balance text-foreground">
      Welcome back
    </h2>
    <p className="text-sm text-pretty text-muted-foreground">
      Sign in to your finances.
    </p>
  </div>
);

export function LoginForm({
  turnstileSiteKey,
  googleEnabled,
  initialError,
}: {
  /** Cloudflare Turnstile's site key; null when the challenge is off. */
  turnstileSiteKey: string | null;
  googleEnabled: boolean;
  /** A message for the `?error=` a Google round trip came back with. */
  initialError: string | null;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  // Set once the credentials are accepted, so the button shows its check
  // while the next page loads instead of spinning on.
  const [signedIn, setSignedIn] = useState(false);
  const [pending, startTransition] = useTransition();
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstile = useRef<TurnstileHandle>(null);
  const awaitingCaptcha = turnstileSiteKey !== null && captchaToken === null;
  const reduce = useReducedMotion();

  // Focus the email field on devices with a precise pointer only: on a phone
  // it would raise the keyboard over the page before anyone has read it.
  useEffect(() => {
    if (window.matchMedia("(pointer: fine)").matches) {
      document.getElementById("email")?.focus();
    }
  }, []);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (awaitingCaptcha) return;
    setError(null);

    startTransition(async () => {
      const { data, error: signInError } = await authClient.signIn.email(
        { email, password },
        captchaToken
          ? { headers: { "x-captcha-response": captchaToken } }
          : undefined,
      );

      if (signInError) {
        // The server spends a token on every attempt, right or wrong.
        turnstile.current?.reset();
        setError(signInError.message ?? "Invalid email or password");
        document.getElementById("password")?.focus();
        return;
      }

      setSignedIn(true);

      // Signing in for an MCP client: the server answers with the client's
      // redirect and the auth client is already navigating there.
      if (data?.redirect) return;

      // A better-auth client call, not a server action — there's no
      // revalidatePath backing this, so router.refresh() still earns its
      // keep. Both calls are wrapped in this inner startTransition (per the
      // Next 16 interactive-apps guide) so the outer `pending` stays true
      // through the navigation itself, instead of flipping back to false
      // and re-enabling the button while the route is still loading.
      startTransition(() => {
        router.push("/app/finance");
        router.refresh();
      });
    });
  }

  return (
    <div className="w-full space-y-6">
      {HEADING}

      <AnimatePresence initial={false}>
        {error ? (
          <motion.div
            key="error"
            initial={reduce ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{ duration: reduce ? 0 : 0.2, ease: "easeOut" }}
          >
            <InlineAlert tone="error">{error}</InlineAlert>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {googleEnabled ? (
        <>
          <GoogleButton
            label="Continue with Google"
            errorPath="/login"
            disabled={pending || signedIn}
          />
          <OrDivider />
        </>
      ) : null}

      <form onSubmit={handleSubmit}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel
              htmlFor="email"
              className="text-xs font-semibold text-foreground"
            >
              Email
            </FieldLabel>
            <div className="relative">
              <Mail className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="email"
                name="email"
                type="email"
                spellCheck={false}
                placeholder="you@example.com"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error) setError(null);
                }}
                className="h-11 rounded-xl pl-10"
              />
            </div>
          </Field>

          <Field>
            <FieldLabel
              htmlFor="password"
              className="text-xs font-semibold text-foreground"
            >
              Password
            </FieldLabel>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                placeholder="••••••••"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError(null);
                }}
                className="h-11 rounded-xl pr-12 pl-10"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute top-1/2 right-1 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? (
                  <EyeOff className="size-4" />
                ) : (
                  <Eye className="size-4" />
                )}
              </button>
            </div>
          </Field>

          {turnstileSiteKey ? (
            <Turnstile
              ref={turnstile}
              siteKey={turnstileSiteKey}
              action="login"
              onToken={setCaptchaToken}
            />
          ) : null}

          <Button
            type="submit"
            disabled={pending || signedIn || awaitingCaptcha}
            variant="accent"
            className="group mt-2 h-12 w-full rounded-xl text-base font-semibold"
          >
            {pending || signedIn ? "Signing in…" : "Sign in"}
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </Button>
        </FieldGroup>
      </form>
    </div>
  );
}
