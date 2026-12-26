"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DISCOVERY_WINDOW,
  type DiscoveryGoal,
  type DiscoveryResult,
  kindsOf,
  type RuleSenders,
  SAMPLE_MAX,
} from "@/lib/finance/mail-discovery";
import { cn } from "@/lib/utils";
import { discoverBankMail } from "../automation/discovery-actions";
import { ConnectGmailButton, type MailboxOption } from "./mail-accounts";
import { NEW_RULE_HREF, NEW_STATEMENT_RULE_HREF } from "./mail-links";
import { Step } from "./mail-rule-parts";
import { SetupResults } from "./mail-setup-results";
import { attempt } from "./statement-view";

const GOALS: { goal: DiscoveryGoal; label: string; detail: string }[] = [
  {
    goal: "alerts",
    label: "Transaction alerts",
    detail: "Emails about a payment become transactions for you to review.",
  },
  {
    goal: "statements",
    label: "Statements",
    detail: "PDF statements are read and checked against your entries.",
  },
  {
    goal: "both",
    label: "Both",
    detail: "Alerts as they arrive, and a statement to check them against.",
  },
];

/**
 * The last look, so coming back from a rule's page doesn't mean looking
 * again. In this tab's memory only: it quotes the owner's mail.
 */
let lastLook: DiscoveryResult | null = null;

/** Guided setup: what to look for, a yes to looking, then what was found. */
export function MailSetup({
  mailboxes,
  rules,
  accountNames,
  aiReady,
}: {
  mailboxes: MailboxOption[];
  /** The senders existing rules already name. */
  rules: RuleSenders;
  accountNames: Record<string, string>;
  /** Whether a site admin has set up an AI model. */
  aiReady: boolean;
}) {
  const active = mailboxes.filter((m) => m.status === "active");
  const selectId = useId();
  const [found, setFound] = useState<DiscoveryResult | null>(() =>
    active.some((m) => m.id === lastLook?.mailboxId) ? lastLook : null,
  );
  const [goal, setGoal] = useState<DiscoveryGoal>(found?.goal ?? "both");
  const [chosenId, setChosenId] = useState<string | null>(
    found?.mailboxId ?? null,
  );
  const mailbox = active.find((m) => m.id === chosenId) ?? active[0] ?? null;
  const [consent, setConsent] = useState(false);
  const [useAi, setUseAi] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [looking, startLook] = useTransition();

  function clearResults() {
    lastLook = null;
    setFound(null);
    setError(null);
  }
  function resetScope() {
    clearResults();
    setConsent(false);
    setUseAi(false);
  }

  function look() {
    if (!mailbox || !consent || looking) return;
    clearResults();
    startLook(async () => {
      const result = await attempt(() =>
        discoverBankMail({
          mailboxId: mailbox.id,
          goal,
          consent,
          useAi: aiReady && useAi,
        }),
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      lastLook = result.data;
      setFound(result.data);
    });
  }

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <h2 className="text-xl font-semibold tracking-tight">Guided setup</h2>
        <p className="text-sm text-muted-foreground text-pretty">
          Find your banks in your mail and get rules to check. No rule is saved
          until you save it yourself.
        </p>
      </div>

      <Step number={1} title="What should Finance read?">
        <RadioGroup
          aria-label="What should Finance read"
          value={goal}
          disabled={looking}
          onValueChange={(value) => {
            resetScope();
            setGoal(value as DiscoveryGoal);
          }}
          className="gap-2"
        >
          {GOALS.map((option) => (
            // biome-ignore lint/a11y/noLabelWithoutControl: the RadioGroupItem renders the control.
            <label
              key={option.goal}
              className={cn(
                "flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors",
                goal === option.goal
                  ? "border-accent-foreground/30 bg-accent/50"
                  : "border-border hover:bg-muted/40",
              )}
            >
              <RadioGroupItem value={option.goal} className="mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">
                  {option.label}
                </span>
                <span className="block text-xs text-muted-foreground text-pretty">
                  {option.detail}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </Step>

      <Step number={2} title="Look for your banks">
        {mailbox ? (
          <>
            {active.length > 1 ? (
              <div className="space-y-1.5">
                <Label htmlFor={selectId}>Look in</Label>
                <NativeSelect
                  id={selectId}
                  className="w-full sm:w-80"
                  value={mailbox.id}
                  disabled={looking}
                  onChange={(event) => {
                    resetScope();
                    setChosenId(event.target.value);
                  }}
                >
                  {active.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.email}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : (
              <p className="text-sm wrap-anywhere">
                In <span className="font-medium">{mailbox.email}</span>
              </p>
            )}

            <div className="space-y-2">
              <Consent
                checked={consent}
                disabled={looking}
                onChange={(value) => {
                  if (!value) resetScope();
                  else setConsent(true);
                }}
                label="Let Finance look at a sample of my mail"
                detail={`${kindsOf(goal)
                  .map(
                    (kind) =>
                      `Up to ${SAMPLE_MAX} emails from ${DISCOVERY_WINDOW[kind]} that look like ${
                        kind === "alerts" ? "bank alerts" : "PDF statements"
                      }.`,
                  )
                  .join(
                    " ",
                  )} It reads who sent them, the subject and the date, and opens one email per suggested sender to check that Gmail verified it. Nothing is imported.`}
              />
              {aiReady ? (
                <Consent
                  checked={useAi}
                  disabled={looking}
                  onChange={(value) => {
                    clearResults();
                    setUseAi(value);
                  }}
                  label="Also ask the AI model (optional)"
                  detail="Tells banks from shops better. It sends the sender addresses and subjects, with numbers, email addresses and your profile name masked where recognised, to the AI provider your site admin chose."
                />
              ) : (
                <p className="text-xs text-muted-foreground text-pretty">
                  No AI model is set up, so senders are picked by common bank
                  wording. A site admin can add a model in Settings.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button
                className="min-h-11 w-full gap-1.5 sm:w-auto"
                loading={looking}
                disabled={!consent || looking}
                onClick={look}
              >
                <Search className="size-4" />
                {found ? "Look again" : "Look for my banks"}
              </Button>
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {looking
                  ? "Looking through the sample. This can take a minute."
                  : consent
                    ? ""
                    : "Tick the first box to start."}
              </p>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground text-pretty">
              Connect the Gmail account your banks write to. Finance can only
              read mail. It can’t send, change or delete any.
            </p>
            <ConnectGmailButton
              label={mailboxes.length > 0 ? "Reconnect Gmail" : "Connect Gmail"}
            />
          </>
        )}
        <div role="alert">
          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        </div>
      </Step>

      {looking ? (
        <div className="space-y-3" aria-hidden="true">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-40 w-full rounded-2xl" />
          ))}
        </div>
      ) : found &&
        mailbox &&
        found.mailboxId === mailbox.id &&
        found.goal === goal ? (
        <SetupResults found={found} rules={rules} accountNames={accountNames} />
      ) : null}

      <section aria-labelledby="setup-by-hand" className="space-y-2">
        <h3 id="setup-by-hand" className="text-sm font-semibold">
          Prefer to do it yourself?
        </h3>
        <p className="text-sm text-muted-foreground text-pretty">
          Start from a blank rule. No mail is read until you ask for matches or
          turn a rule on.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Link
            href={NEW_RULE_HREF}
            className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}
          >
            New transaction rule
          </Link>
          <Link
            href={NEW_STATEMENT_RULE_HREF}
            className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}
          >
            New statement rule
          </Link>
        </div>
      </section>
    </div>
  );
}

function Consent({
  checked,
  disabled,
  onChange,
  label,
  detail,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  detail: string;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox renders the control.
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3 hover:bg-muted/40">
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="mt-0.5"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground text-pretty">
          {detail}
        </span>
      </span>
    </label>
  );
}
