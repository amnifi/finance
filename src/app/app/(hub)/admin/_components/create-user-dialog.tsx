"use client";

import { UserPlus } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchSelect } from "@/components/ui/search-select";
import { toast } from "@/components/ui/toast";
import type { AppSlug } from "@/lib/app-slugs";
import { createUserAction, type SiteRole } from "../actions";
import { AppPicker } from "./app-picker";
import { FamilyCreationToggle } from "./family-creation-toggle";

/** A new account starts with Finance. */
const DEFAULT_APPS: AppSlug[] = ["finance"];

/** Sign-up is disabled app-wide, so this dialog is how accounts come into
 * existence outside `pnpm db:seed`. */
export function CreateUserDialog() {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<SiteRole>("user");
  const [emailVerified, setEmailVerified] = useState(true);
  const [apps, setApps] = useState<AppSlug[]>(DEFAULT_APPS);
  const [canCreateFamily, setCanCreateFamily] = useState(false);
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const roleId = useId();

  function reset() {
    setName("");
    setEmail("");
    setPassword("");
    setRole("user");
    setEmailVerified(true);
    setApps(DEFAULT_APPS);
    setCanCreateFamily(false);
    setError(null);
  }

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await createUserAction({
        name,
        email,
        password,
        role,
        emailVerified,
        apps,
        canCreateFamily,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      reset();
      toast.add({ type: "success", title: `Created ${email.trim()}.` });
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="accent" />}>
        <UserPlus className="size-4" />
        <span>New user</span>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="flex items-start gap-3 pr-8">
            <IconTile icon={UserPlus} tone="brand" size="md" />
            <DialogHeader className="min-w-0 flex-1 pt-0.5">
              <DialogTitle>Create an account</DialogTitle>
              <DialogDescription>
                Self sign-up is off, so accounts are made here. Send the
                password over a channel you trust.
              </DialogDescription>
            </DialogHeader>
          </div>

          <div className="grid gap-2">
            <Label htmlFor={nameId}>Name</Label>
            <Input
              id={nameId}
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              autoComplete="off"
            />
          </div>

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

          <div className="grid gap-2">
            <Label htmlFor={passwordId}>Password</Label>
            <Input
              id={passwordId}
              name="password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              minLength={8}
              required
              autoComplete="new-password"
            />
            <p className="text-xs text-muted-foreground">
              At least 8 characters.
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor={roleId}>Role</Label>
            <SearchSelect
              id={roleId}
              value={role}
              onValueChange={(value) => setRole(value as SiteRole)}
            >
              <option value="user">User — keeps their own finances</option>
              <option value="admin">
                Admin — full control of every account
              </option>
            </SearchSelect>
          </div>

          <fieldset className="grid gap-2" disabled={role === "admin"}>
            <legend className="mb-2 text-sm font-medium text-foreground">
              Apps
            </legend>
            <AppPicker
              value={role === "admin" ? ["finance"] : apps}
              onChange={setApps}
              disabled={role === "admin"}
            />
            {role === "admin" ? (
              <p className="text-xs text-muted-foreground">
                Admins always have every app.
              </p>
            ) : null}
          </fieldset>

          <FamilyCreationToggle
            checked={role === "admin" ? true : canCreateFamily}
            onChange={setCanCreateFamily}
            disabled={role === "admin"}
          />

          {/* biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox renders the control. */}
          <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3">
            <Checkbox
              checked={emailVerified}
              onCheckedChange={(checked) => setEmailVerified(checked === true)}
              className="mt-0.5"
            />
            <span className="space-y-1">
              <span className="block text-sm font-medium text-foreground">
                Mark the email verified
              </span>
              <span className="block text-xs font-normal text-pretty text-muted-foreground">
                Sign-in requires a verified email. Leave this off only if you
                want them to confirm the address first.
              </span>
            </span>
          </label>

          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? "Creating…" : "Create user"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
