"use client";

import { Mail } from "lucide-react";
import { type ReactNode, useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchSelect } from "@/components/ui/search-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { inviteMemberAction, provisionMemberAction } from "../actions";

type Role = "member" | "admin";

/**
 * The two ways to add someone, as a form: create a login for a person with no
 * account, or invite an existing account. Shared by the Add member dialog and
 * step 2 of the setup flow, so both call the same actions and word the same
 * results. `footer` renders the buttons inside the form; leave it out for a
 * single full-width submit button.
 */
export function AddMemberForm({
  canAddAdmins,
  disabled = false,
  onAdded,
  onPendingChange,
  footer,
}: {
  canAddAdmins: boolean;
  disabled?: boolean;
  /** After the person was added or invited, once the form has reset. */
  onAdded?: () => void;
  onPendingChange?: (pending: boolean) => void;
  footer?: (state: {
    pending: boolean;
    submitLabel: string;
    submitIcon: ReactNode;
  }) => ReactNode;
}) {
  const [mode, setMode] = useState("create");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const nameId = useId();
  const emailId = useId();
  const roleId = useId();

  function submit() {
    setError(null);
    const address = email.trim();
    onPendingChange?.(true);
    startTransition(async () => {
      let result: { ok: true } | { ok: false; error: string };
      let success: string;
      if (mode === "create") {
        const created = await provisionMemberAction({ name, email, role });
        result = created;
        success =
          created.ok && created.data?.resent
            ? `Sent ${address} a new link to set a password.`
            : `Created a login for ${address} and emailed them a link to set a password.`;
      } else {
        result = await inviteMemberAction({ email, role });
        success = `Invited ${address}. They can accept from their Family page.`;
      }
      onPendingChange?.(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setName("");
      setEmail("");
      setRole("member");
      toast.add({ type: "success", title: success });
      onAdded?.();
    });
  }

  const submitLabel = pending
    ? "Sending…"
    : mode === "create"
      ? "Create login"
      : "Send invitation";

  const roleField = (
    <div className="grid gap-2">
      <Label htmlFor={roleId}>Role</Label>
      <SearchSelect
        id={roleId}
        value={role}
        onValueChange={(value) => setRole(value as Role)}
        disabled={!canAddAdmins}
      >
        <option value="member">Member — manages only their own Finance</option>
        {canAddAdmins ? (
          <option value="admin">Admin — can add and remove members</option>
        ) : null}
      </SearchSelect>
      {canAddAdmins ? null : (
        <p className="text-xs text-muted-foreground">
          Only the owner can add admins.
        </p>
      )}
    </div>
  );

  const emailField = (
    <div className="grid gap-2">
      <Label htmlFor={emailId}>Email</Label>
      <Input
        id={emailId}
        name="email"
        type="email"
        inputMode="email"
        spellCheck={false}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        required
        autoComplete="off"
      />
    </div>
  );

  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Tabs
        value={mode}
        onValueChange={(next) => {
          if (typeof next === "string") {
            setMode(next);
            setError(null);
          }
        }}
        className="gap-4"
      >
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="create" className="pointer-coarse:min-h-11">
            Create a login
          </TabsTrigger>
          <TabsTrigger value="invite" className="pointer-coarse:min-h-11">
            Invite an account
          </TabsTrigger>
        </TabsList>

        <TabsContent value="create" className="grid gap-4">
          <p className="text-xs text-pretty text-muted-foreground">
            For someone with no account yet. We email them a link to set their
            own password, so you never handle it.
          </p>
          <div className="grid gap-2">
            <Label htmlFor={nameId}>Name</Label>
            <Input
              id={nameId}
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required={mode === "create"}
              autoComplete="off"
            />
          </div>
          {emailField}
          {roleField}
        </TabsContent>

        <TabsContent value="invite" className="grid gap-4">
          <p className="text-xs text-pretty text-muted-foreground">
            For someone who already has an account. They’ll see the invitation
            on their Family page and choose whether to join. It works for the
            account’s verified email address.
          </p>
          {emailField}
          {roleField}
        </TabsContent>
      </Tabs>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      {footer ? (
        footer({
          pending,
          submitLabel,
          submitIcon: <Mail className="size-3.5" />,
        })
      ) : (
        <Button
          type="submit"
          className="h-11 w-full sm:h-9 sm:w-fit"
          disabled={pending || disabled}
        >
          <Mail className="size-3.5" />
          {submitLabel}
        </Button>
      )}
    </form>
  );
}
