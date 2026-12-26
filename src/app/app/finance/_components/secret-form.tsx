"use client";

import { Eye, EyeOff, KeyRound } from "lucide-react";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { saveSecret } from "../automation/statement-actions";
import { FormDialog, SelectField, TextField } from "./form-dialog";
import { attempt, focusLost, secretInput, startNotice } from "./statement-view";

export type SecretOption = { id: string; name: string };

/** Stands for "Add a new password" in the picker. */
export const NEW_SECRET = "new";

/**
 * A password being typed. Uncontrolled, so it is never held in state, and
 * gone as soon as the field leaves the screen.
 */
function PasswordInput({
  label,
  hint,
  ...props
}: React.ComponentProps<typeof Input> & { label: string; hint?: string }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-xs font-semibold">
        {label}
      </Label>
      <div className="flex gap-2">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          autoComplete="new-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={128}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="h-11 min-w-0 flex-1 sm:h-10"
          {...props}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={shown ? "Hide password" : "Show password"}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? <EyeOff /> : <Eye />}
        </Button>
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Adds a secret, or renames one and replaces its password. */
export function SecretDialog({
  trigger,
  secret,
}: {
  trigger: React.ReactElement;
  secret?: SecretOption;
}) {
  const id = useId();
  return (
    <FormDialog
      trigger={trigger}
      icon={KeyRound}
      tone="indigo"
      title={
        secret ? (
          <span className="wrap-anywhere">Edit {secret.name}</span>
        ) : (
          "Add a password"
        )
      }
      description="A password that opens statement PDFs. Once saved, it can’t be viewed again."
      submitLabel={secret ? "Save" : "Add password"}
      successMessage={secret ? "Password saved" : "Password added"}
      action={async (formData) => {
        const input = secretInput(
          secret?.id ?? null,
          String(formData.get("name") ?? ""),
          String(formData.get("value") ?? ""),
        );
        const result = await attempt(() => saveSecret(input));
        if (!result.ok) return result;
        const notice = startNotice("secret", result.data.started);
        return { ok: true, notice: notice ?? undefined };
      }}
    >
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name"
        placeholder="HDFC statements"
        defaultValue={secret?.name}
        maxLength={60}
        required
      />
      <PasswordInput
        name="value"
        label={secret ? "New password" : "Password"}
        hint={secret ? "Leave empty to keep the current one" : undefined}
        required={!secret}
      />
    </FormDialog>
  );
}

/**
 * Chooses a saved secret, or adds one in place without leaving the form
 * around it. The new one is saved on its own button, then chosen.
 */
export function SecretPicker({
  secrets,
  value,
  onChange,
  emptyLabel,
  disabled,
}: {
  secrets: SecretOption[];
  value: string;
  onChange: (value: string) => void;
  emptyLabel: string;
  disabled?: boolean;
}) {
  const id = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const [added, setAdded] = useState<SecretOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSave] = useTransition();
  // The picker is disabled while saving, so focus waits for it.
  const refocus = useRef(false);
  useEffect(() => {
    if (saving || !refocus.current) return;
    refocus.current = false;
    if (!focusLost()) return;
    document.getElementById(`${id}-select`)?.focus();
  }, [saving, id]);
  const options = [
    ...secrets,
    ...added.filter((a) => !secrets.some((s) => s.id === a.id)),
  ];

  function add() {
    const name = nameRef.current?.value ?? "";
    const password = valueRef.current?.value ?? "";
    setError(null);
    startSave(async () => {
      const result = await attempt(() => saveSecret({ name, value: password }));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // A new password has nothing waiting on it, but say so if that changes.
      const notice = startNotice("secret", result.data.started);
      if (notice) toast.add({ type: "info", title: notice, timeout: 10_000 });
      setAdded((all) => [...all, { id: result.data.id, name: name.trim() }]);
      onChange(result.data.id);
      refocus.current = true;
    });
  }

  // Enter here saves the secret, not the form around it.
  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (!saving) add();
  }

  return (
    <div className="min-w-0 space-y-3">
      <SelectField
        id={`${id}-select`}
        name="secretId"
        label="PDF password"
        value={value}
        onValueChange={onChange}
        disabled={disabled || saving}
      >
        <option value="">{emptyLabel}</option>
        {options.map((secret) => (
          <option key={secret.id} value={secret.id}>
            {secret.name}
          </option>
        ))}
        <option value={NEW_SECRET}>Add a new password</option>
      </SelectField>
      {value === NEW_SECRET ? (
        <div className="space-y-3 rounded-xl bg-muted/50 p-3">
          <div className="space-y-2">
            <Label htmlFor={`${id}-name`} className="text-xs font-semibold">
              Secret name
            </Label>
            <Input
              id={`${id}-name`}
              ref={nameRef}
              autoComplete="off"
              maxLength={60}
              onKeyDown={onKeyDown}
              className="h-11 sm:h-10"
            />
          </div>
          <PasswordInput
            ref={valueRef}
            label="Password"
            hint="Once saved, it can’t be viewed again."
            onKeyDown={onKeyDown}
          />
          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
          <Button
            type="button"
            variant="outline"
            loading={saving}
            onClick={add}
          >
            Add password
          </Button>
        </div>
      ) : null}
    </div>
  );
}
