"use client";

import type { LucideIcon } from "lucide-react";
import { CircleAlert, LoaderCircle } from "lucide-react";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchSelect } from "@/components/ui/search-select";
import { toast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/actions";
import { cn } from "@/lib/utils";
import { AccountSelect } from "./account-select";
import { CategorySelect } from "./category-select";

/** One answer to a question asked before saving, and the fields it adds. */
export type SubmitChoice = {
  label: string;
  fields?: Record<string, string>;
};

/** A question put to the person before the form is sent. */
export type SubmitQuestion = {
  message: string;
  choices: SubmitChoice[];
};

/**
 * Create/edit dialog shared by every Finance form. The fields are plain named
 * inputs, so the server action reads them straight off `FormData`.
 */
export function FormDialog({
  trigger,
  icon,
  tone = "amber",
  title,
  description,
  submitLabel,
  successMessage,
  action,
  size = "default",
  ask,
  submitDisabled = false,
  children,
}: {
  trigger: React.ReactElement;
  /** `wide` gives a long form room for three columns from `md` up. */
  size?: "default" | "wide";
  icon: LucideIcon;
  tone?: Tone;
  title: React.ReactNode;
  description?: string;
  submitLabel: string;
  successMessage: string;
  /** `notice`: something to add to the success message, shown as one. */
  action: (formData: FormData) => Promise<ActionResult & { notice?: string }>;
  /** Asks before saving when it returns a question; the answer's fields are sent too. */
  ask?: (formData: FormData) => SubmitQuestion | null;
  /** Holds Save back while the form is missing an answer it explains. */
  submitDisabled?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<{
    question: SubmitQuestion;
    formData: FormData;
  } | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  // Bumped on every refusal so a repeated message still moves focus.
  const [refusals, setRefusals] = useState(0);

  // Once the refusal is on screen, focus the first field marked invalid, else
  // the alert itself, so a keyboard or screen-reader user lands on the problem.
  useEffect(() => {
    if (refusals === 0) return;
    const invalid = formRef.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"]',
    );
    (invalid ?? alertRef.current)?.focus();
  }, [refusals]);

  // `onSubmit`, not `<form action>`: a form action resets the form after every
  // submit, which snaps a controlled <select> back to its first option in the
  // DOM while React state keeps the old value, so the next submit sends the
  // wrong type. It would also wipe the fields whenever the server refuses.
  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    const asked = ask?.(formData);
    if (asked) {
      setQuestion({ question: asked, formData });
      return;
    }
    send(formData);
  }

  function answer(choice: SubmitChoice) {
    if (!question) return;
    const formData = new FormData();
    for (const [key, value] of question.formData) formData.append(key, value);
    for (const [key, value] of Object.entries(choice.fields ?? {})) {
      formData.set(key, value);
    }
    setChosen(choice.label);
    send(formData, () => setQuestion(null));
  }

  function send(formData: FormData, onDone?: () => void) {
    startTransition(async () => {
      const result = await action(formData);
      onDone?.();
      if (!result.ok) {
        setError(result.error);
        setRefusals((n) => n + 1);
        return;
      }
      setOpen(false);
      toast.add(
        result.notice
          ? {
              type: "info",
              title: successMessage,
              description: result.notice,
              timeout: 10_000,
            }
          : { type: "success", title: successMessage },
      );
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        if (!next) {
          setError(null);
          setQuestion(null);
        }
      }}
    >
      <DialogTrigger render={trigger} />
      <DialogContent
        className={cn(
          "rounded-2xl shadow-lift",
          size === "wide" ? "sm:max-w-lg md:max-w-3xl" : "sm:max-w-lg",
        )}
      >
        <form ref={formRef} onSubmit={onSubmit} className="grid gap-5">
          <div className="flex items-start gap-3 pr-8">
            <IconTile icon={icon} tone={tone} size="md" />
            <DialogHeader className="min-w-0 flex-1 pt-0.5">
              <DialogTitle className="text-lg font-semibold text-balance">
                {title}
              </DialogTitle>
              {description ? (
                <DialogDescription>{description}</DialogDescription>
              ) : null}
            </DialogHeader>
          </div>

          {/* Locked while a question is open: the answer sends the values
              read at Save, so an edit made meanwhile would be lost. Back
              unlocks them. */}
          <fieldset
            disabled={question !== null}
            className="grid min-w-0 gap-4 disabled:opacity-60"
          >
            {children}
          </fieldset>

          {error ? (
            <p
              ref={alertRef}
              role="alert"
              tabIndex={-1}
              className="flex items-center gap-1.5 text-xs font-medium text-destructive outline-none"
            >
              <CircleAlert className="size-3.5 shrink-0" />
              {error}
            </p>
          ) : null}

          {question ? (
            <div
              role="alertdialog"
              aria-label="Before saving"
              className="grid gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3"
            >
              <p className="text-xs font-medium text-pretty">
                {question.question.message}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => setQuestion(null)}
                  className="text-xs"
                >
                  Back
                </Button>
                {question.question.choices.map((choice, index) => (
                  <Button
                    key={choice.label}
                    type="button"
                    size="sm"
                    variant={index === 0 ? "default" : "outline"}
                    disabled={pending}
                    onClick={() => answer(choice)}
                    className="gap-1.5 text-xs"
                  >
                    {pending && chosen === choice.label ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : null}
                    {choice.label}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          <DialogFooter className={question ? "hidden" : undefined}>
            <Button
              type="submit"
              size="sm"
              disabled={pending || submitDisabled}
              className="w-full gap-1.5 text-xs sm:w-auto"
            >
              {pending ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : null}
              {pending ? "Saving…" : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TextField({
  label,
  hint,
  className,
  ...props
}: React.ComponentProps<typeof Input> & { label: string; hint?: string }) {
  const hintId = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={props.id} className="text-xs font-semibold">
        {label}
      </Label>
      {/* Base UI refuses a changed defaultValue on a mounted input. Saving
          revalidates the page while the dialog is still closing, so a new
          default means a new input rather than a warning. */}
      <Input
        key={String(props.defaultValue ?? "")}
        autoComplete="off"
        className={className ?? "h-11 sm:h-10"}
        {...props}
        aria-describedby={
          [props["aria-describedby"], hint ? hintId : null]
            .filter(Boolean)
            .join(" ") || undefined
        }
      />
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground text-pretty">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function SelectField({
  label,
  hint,
  children,
  ...props
}: React.ComponentProps<typeof SearchSelect> & {
  label: string;
  hint?: string;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={props.id} className="text-xs font-semibold">
        {label}
      </Label>
      <SearchSelect {...props}>{children}</SearchSelect>
      {hint ? (
        <p className="text-xs text-muted-foreground text-pretty">{hint}</p>
      ) : null}
    </div>
  );
}

export function AccountField({
  label,
  hint,
  ...props
}: React.ComponentProps<typeof AccountSelect> & {
  label: string;
  hint?: string;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={props.id} className="text-xs font-semibold">
        {label}
      </Label>
      <AccountSelect {...props} />
      {hint ? (
        <p className="text-xs text-muted-foreground text-pretty">{hint}</p>
      ) : null}
    </div>
  );
}

export function CategoryField({
  label,
  hint,
  ...props
}: React.ComponentProps<typeof CategorySelect> & {
  label: string;
  hint?: string;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={props.id} className="text-xs font-semibold">
        {label}
      </Label>
      <CategorySelect {...props} />
      {hint ? (
        <p className="text-xs text-muted-foreground text-pretty">{hint}</p>
      ) : null}
    </div>
  );
}

/**
 * A short either/or choice as a row of buttons, for the few fields where a
 * dropdown hides options that fit on screen. Radio inputs underneath, so the
 * value submits with the form like any other field.
 */
export function SegmentedField<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
}: {
  name: string;
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="mb-1.5 text-xs font-semibold">{label}</legend>
      <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-muted p-1">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex h-9 cursor-pointer items-center justify-center truncate rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors has-checked:bg-background has-checked:text-foreground has-checked:shadow-soft has-focus-visible:ring-2 has-focus-visible:ring-ring"
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
