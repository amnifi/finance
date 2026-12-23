"use client";

import { ArrowRight, KeyRound, Mail, MailCheck, User } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { Turnstile, type TurnstileHandle } from "@/components/turnstile";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { GoogleButton, OrDivider } from "../login/google-button";

const MIN_PASSWORD = 8;

/**
 * Email and password sign-up, plus Google when it is configured. Rendered only
 * while the admin's sign-up switch is on; the server refuses it anyway when
 * the switch is off, so a stale page can't slip one through.
 *
 * The account must confirm its email before it can sign in; the emailed link
 * signs it in and lands on Finance.
 */
export function SignupForm({
  googleEnabled,
  turnstileSiteKey,
  initialError,
}: {
  googleEnabled: boolean;
  /** Cloudflare Turnstile's site key; null when the challenge is off. */
  turnstileSiteKey: string | null;
  initialError: string | null;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(initialError);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstile = useRef<TurnstileHandle>(null);
  const awaitingCaptcha = turnstileSiteKey !== null && captchaToken === null;

  useEffect(() => {
    if (window.matchMedia("(pointer: fine)").matches) {
      document.getElementById("name")?.focus();
    }
  }, []);

  const tooShort = password.length > 0 && password.length < MIN_PASSWORD;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (awaitingCaptcha) return;
    if (password.length < MIN_PASSWORD) {
      setError(`Passwords must be at least ${MIN_PASSWORD} characters.`);
      return;
    }
    setError(null);
    startTransition(async () => {
      const { error: signUpError } = await authClient.signUp.email(
        {
          name: name.trim(),
          email: email.trim(),
          password,
          callbackURL: "/app/finance",
        },
        captchaToken
          ? { headers: { "x-captcha-response": captchaToken } }
          : undefined,
      );
      if (signUpError) {
        // The server spends a token on every attempt.
        turnstile.current?.reset();
        setError(
          signUpError.code === "SIGNUP_DISABLED"
            ? "Sign-up has just been turned off. Ask an administrator to create your account."
            : (signUpError.message ?? "Couldn't create the account."),
        );
        return;
      }
      setSentTo(email.trim());
    });
  }

  if (sentTo) {
    return (
      <div className="space-y-4" aria-live="polite">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-accent text-accent-foreground">
          <MailCheck className="size-6" />
        </span>
        <h2 className="text-2xl font-bold tracking-tight text-balance text-foreground">
          Check your inbox
        </h2>
        <p className="text-sm text-pretty text-muted-foreground">
          We sent a confirmation link to{" "}
          <strong className="break-all text-foreground">{sentTo}</strong>. Open
          it to finish creating your account; it signs you straight in.
        </p>
      </div>
    );
  }

  return (
    <div className="w-full space-y-6">
      <div className="space-y-1.5">
        <h2 className="text-2xl font-bold tracking-tight text-balance text-foreground">
          Create your account
        </h2>
        <p className="text-sm text-pretty text-muted-foreground">
          Track your accounts, cards and monthly bills in one place.
        </p>
      </div>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      {googleEnabled ? (
        <>
          <GoogleButton
            label="Sign up with Google"
            errorPath="/signup"
            disabled={pending}
          />
          <OrDivider />
        </>
      ) : null}

      <form onSubmit={handleSubmit}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel
              htmlFor="name"
              className="text-xs font-semibold text-foreground"
            >
              Name
            </FieldLabel>
            <div className="relative">
              <User className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="name"
                name="name"
                autoComplete="name"
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="h-11 rounded-xl pl-10"
              />
            </div>
          </Field>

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
                onChange={(event) => setEmail(event.target.value)}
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
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={tooShort || undefined}
                aria-describedby="password-hint"
                className="h-11 rounded-xl pl-10"
              />
            </div>
            <p
              id="password-hint"
              className={
                tooShort
                  ? "text-xs text-destructive"
                  : "text-xs text-muted-foreground"
              }
            >
              At least {MIN_PASSWORD} characters.
            </p>
          </Field>

          {turnstileSiteKey ? (
            <Turnstile
              ref={turnstile}
              siteKey={turnstileSiteKey}
              action="signup"
              onToken={setCaptchaToken}
            />
          ) : null}

          <Button
            type="submit"
            disabled={pending || awaitingCaptcha}
            variant="accent"
            className="group mt-2 h-12 w-full rounded-xl text-base font-semibold"
          >
            {pending ? "Creating account…" : "Create account"}
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </Button>
        </FieldGroup>
      </form>
    </div>
  );
}
