"use client";

import {
  KeyRound,
  LayoutGrid,
  LogIn,
  MoreHorizontal,
  ShieldCheck,
  ShieldX,
  Trash2,
  UserRound,
  UserX,
} from "lucide-react";
import { useId, useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchSelect } from "@/components/ui/search-select";
import { toast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/actions";
import type { AdminUserRow } from "@/lib/admin/queries";
import type { AppSlug } from "@/lib/app-slugs";
import {
  banUserAction,
  impersonateUserAction,
  removeUserAction,
  revokeUserSessionsAction,
  setFamilyCreationAction,
  setUserAppsAction,
  setUserPasswordAction,
  setUserRoleAction,
  unbanUserAction,
} from "../actions";
import { AppPicker } from "./app-picker";
import { FamilyCreationToggle } from "./family-creation-toggle";

const ITEM_CLASS = "min-h-11 cursor-pointer gap-3 sm:min-h-9";

const BAN_DURATIONS = [
  { value: "", label: "Until an admin lifts it" },
  { value: "1", label: "1 day" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
];

type Confirm = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  success: string;
  run: () => Promise<ActionResult>;
};

/**
 * Per-user actions. The dropdown only *opens* things: every confirmation
 * lives in a controlled dialog rendered as a sibling, since a dialog mounted
 * inside a menu item unmounts with the menu the moment it's clicked.
 */
export function UserRowActions({
  user,
  isSelf,
}: {
  user: AdminUserRow;
  isSelf: boolean;
}) {
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [banOpen, setBanOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [appsOpen, setAppsOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(descriptor: Confirm) {
    setError(null);
    startTransition(async () => {
      const result = await descriptor.run();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setConfirm(null);
      toast.add({ type: "success", title: descriptor.success });
    });
  }

  const label = user.name || user.email;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="size-11 shrink-0 sm:size-9"
              aria-label={`Actions for ${label}`}
            />
          }
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6} className="w-60 p-1.5">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="truncate text-xs text-muted-foreground">
              {user.email}
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator className="my-1" />

          <DropdownMenuItem
            className={ITEM_CLASS}
            disabled={isSelf}
            onClick={() =>
              setConfirm({
                title: user.isAdmin ? "Revoke admin?" : "Make admin?",
                description: user.isAdmin
                  ? `${label} loses the admin dashboard and every account it controls.`
                  : `${label} gets full control of every account on this install, including yours.`,
                confirmLabel: user.isAdmin ? "Revoke admin" : "Make admin",
                destructive: user.isAdmin,
                success: user.isAdmin
                  ? `${label} is no longer an admin.`
                  : `${label} is now an admin.`,
                run: () =>
                  setUserRoleAction(user.id, user.isAdmin ? "user" : "admin"),
              })
            }
          >
            <IconTile
              icon={user.isAdmin ? UserRound : ShieldCheck}
              tone={user.isAdmin ? "slate" : "violet"}
              size="xs"
            />
            <span className="flex-1">
              {user.isAdmin ? "Revoke admin" : "Make admin"}
            </span>
          </DropdownMenuItem>

          <DropdownMenuItem
            className={ITEM_CLASS}
            disabled={user.isAdmin}
            onClick={() => {
              setError(null);
              setAppsOpen(true);
            }}
          >
            <IconTile icon={LayoutGrid} tone="emerald" size="xs" />
            <span className="flex-1">Manage access</span>
          </DropdownMenuItem>

          <DropdownMenuItem
            className={ITEM_CLASS}
            disabled={isSelf || user.isAdmin || user.banned}
            onClick={() =>
              setConfirm({
                title: `Sign in as ${label}?`,
                description:
                  "Your session is swapped for theirs until you stop impersonating. Everything you do is recorded against your admin account.",
                confirmLabel: "Sign in as user",
                success: `Signed in as ${label}.`,
                run: () => impersonateUserAction(user.id),
              })
            }
          >
            <IconTile icon={LogIn} tone="indigo" size="xs" />
            <span className="flex-1">Sign in as user</span>
          </DropdownMenuItem>

          <DropdownMenuItem
            className={ITEM_CLASS}
            onClick={() => {
              setError(null);
              setPasswordOpen(true);
            }}
          >
            <IconTile icon={KeyRound} tone="amber" size="xs" />
            <span className="flex-1">Set password</span>
          </DropdownMenuItem>

          <DropdownMenuItem
            className={ITEM_CLASS}
            disabled={user.activeSessions === 0}
            onClick={() =>
              setConfirm({
                title: "Sign out everywhere?",
                description: `Revokes all ${user.activeSessions} of ${label}’s sessions. They’ll have to sign in again.`,
                confirmLabel: "Revoke sessions",
                destructive: true,
                success: `Signed ${label} out everywhere.`,
                run: () => revokeUserSessionsAction(user.id),
              })
            }
          >
            <IconTile icon={UserX} tone="slate" size="xs" />
            <span className="flex-1">Sign out everywhere</span>
          </DropdownMenuItem>

          <DropdownMenuSeparator className="my-1" />

          {user.banned ? (
            <DropdownMenuItem
              className={ITEM_CLASS}
              onClick={() =>
                setConfirm({
                  title: "Lift the ban?",
                  description: `${label} will be able to sign in again.`,
                  confirmLabel: "Unban",
                  success: `${label} can sign in again.`,
                  run: () => unbanUserAction(user.id),
                })
              }
            >
              <IconTile icon={ShieldCheck} tone="emerald" size="xs" />
              <span className="flex-1">Lift ban</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              className={ITEM_CLASS}
              disabled={isSelf}
              onClick={() => {
                setError(null);
                setBanOpen(true);
              }}
            >
              <IconTile icon={ShieldX} tone="rose" size="xs" />
              <span className="flex-1">Ban user</span>
            </DropdownMenuItem>
          )}

          <DropdownMenuItem
            variant="destructive"
            className={ITEM_CLASS}
            disabled={isSelf}
            onClick={() =>
              setConfirm({
                title: `Delete ${label}?`,
                description:
                  "Permanent. Their sessions, credentials, family memberships and finance records go with the account.",
                confirmLabel: "Delete account",
                destructive: true,
                success: `Deleted ${label}.`,
                run: () => removeUserAction(user.id),
              })
            }
          >
            <IconTile icon={Trash2} tone="rose" size="xs" />
            <span className="flex-1">Delete account</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(next) => {
          if (pending) return;
          if (!next) {
            setConfirm(null);
            setError(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={confirm?.destructive ? "destructive" : "default"}
              disabled={pending}
              onClick={() => {
                if (confirm) run(confirm);
              }}
            >
              {pending ? "Working…" : confirm?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <BanDialog
        user={user}
        open={banOpen}
        pending={pending}
        error={error}
        onOpenChange={(next) => {
          if (pending) return;
          setBanOpen(next);
          if (!next) setError(null);
        }}
        onSubmit={(reason, days) => {
          setError(null);
          startTransition(async () => {
            const result = await banUserAction(user.id, reason, days);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setBanOpen(false);
            toast.add({ type: "success", title: `Banned ${label}.` });
          });
        }}
      />

      <AppsDialog
        user={user}
        open={appsOpen}
        pending={pending}
        error={error}
        onOpenChange={(next) => {
          if (pending) return;
          setAppsOpen(next);
          if (!next) setError(null);
        }}
        onSubmit={(apps, canCreateFamily) => {
          setError(null);
          startTransition(async () => {
            const result = await setUserAppsAction(user.id, apps);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            if (canCreateFamily !== user.canCreateFamily) {
              const family = await setFamilyCreationAction(
                user.id,
                canCreateFamily,
              );
              if (!family.ok) {
                setError(family.error);
                return;
              }
            }
            setAppsOpen(false);
            toast.add({
              type: "success",
              title: `Access updated for ${label}.`,
            });
          });
        }}
      />

      <PasswordDialog
        user={user}
        open={passwordOpen}
        pending={pending}
        error={error}
        onOpenChange={(next) => {
          if (pending) return;
          setPasswordOpen(next);
          if (!next) setError(null);
        }}
        onSubmit={(password) => {
          setError(null);
          startTransition(async () => {
            const result = await setUserPasswordAction(user.id, password);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setPasswordOpen(false);
            toast.add({
              type: "success",
              title: `Password set for ${label}.`,
            });
          });
        }}
      />
    </>
  );
}

function BanDialog({
  user,
  open,
  pending,
  error,
  onOpenChange,
  onSubmit,
}: {
  user: AdminUserRow;
  open: boolean;
  pending: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (reason: string, days?: number) => void;
}) {
  const reasonId = useId();
  const durationId = useId();
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState("");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(reason, duration ? Number(duration) : undefined);
          }}
        >
          <div className="flex items-start gap-3 pr-8">
            <IconTile icon={ShieldX} tone="rose" variant="solid" size="md" />
            <DialogHeader className="min-w-0 flex-1 pt-0.5">
              <DialogTitle>Ban {user.name || user.email}?</DialogTitle>
              <DialogDescription>
                Signs them out everywhere and blocks sign-in. The reason is
                shown to them on the login screen.
              </DialogDescription>
            </DialogHeader>
          </div>

          <div className="grid gap-2">
            <Label htmlFor={reasonId}>Reason</Label>
            <Input
              id={reasonId}
              name="reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Shared credentials…"
              autoComplete="off"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor={durationId}>Duration</Label>
            <SearchSelect
              id={durationId}
              value={duration}
              onValueChange={(value) => setDuration(value)}
            >
              {BAN_DURATIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SearchSelect>
          </div>

          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              size="sm"
              disabled={pending}
            >
              {pending ? "Banning…" : "Ban user"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AppsDialog({
  user,
  open,
  pending,
  error,
  onOpenChange,
  onSubmit,
}: {
  user: AdminUserRow;
  open: boolean;
  pending: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (apps: AppSlug[], canCreateFamily: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {/* Mounted only while open, so each opening starts from what is saved
            rather than an abandoned edit. */}
        <AppsForm
          user={user}
          pending={pending}
          error={error}
          onCancel={() => onOpenChange(false)}
          onSubmit={onSubmit}
        />
      </DialogContent>
    </Dialog>
  );
}

function AppsForm({
  user,
  pending,
  error,
  onCancel,
  onSubmit,
}: {
  user: AdminUserRow;
  pending: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (apps: AppSlug[], canCreateFamily: boolean) => void;
}) {
  const [apps, setApps] = useState<AppSlug[]>(user.apps);
  const [canCreateFamily, setCanCreateFamily] = useState(user.canCreateFamily);

  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(apps, canCreateFamily);
      }}
    >
      <div className="flex items-start gap-3 pr-8">
        <IconTile icon={LayoutGrid} tone="emerald" variant="solid" size="md" />
        <DialogHeader className="min-w-0 flex-1 pt-0.5">
          <DialogTitle>Access for {user.name || user.email}</DialogTitle>
          <DialogDescription>
            Takes effect on their next request. Turning an app off also stops
            its assistant and MCP tools.
          </DialogDescription>
        </DialogHeader>
      </div>

      <AppPicker value={apps} onChange={setApps} disabled={pending} />
      <FamilyCreationToggle
        checked={canCreateFamily}
        onChange={setCanCreateFamily}
        disabled={pending}
      />

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save access"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function PasswordDialog({
  user,
  open,
  pending,
  error,
  onOpenChange,
  onSubmit,
}: {
  user: AdminUserRow;
  open: boolean;
  pending: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (password: string) => void;
}) {
  const passwordId = useId();
  const [password, setPassword] = useState("");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setPassword("");
      }}
    >
      <DialogContent className="sm:max-w-md">
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(password);
          }}
        >
          <div className="flex items-start gap-3 pr-8">
            <IconTile icon={KeyRound} tone="amber" variant="solid" size="md" />
            <DialogHeader className="min-w-0 flex-1 pt-0.5">
              <DialogTitle>Set a new password</DialogTitle>
              <DialogDescription>
                Replaces the password on {user.email}, signs them out on every
                device and disconnects their apps.
              </DialogDescription>
            </DialogHeader>
          </div>

          <div className="grid gap-2">
            <Label htmlFor={passwordId}>New password</Label>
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
              At least 8 characters. Send it to them over a channel you trust.
            </p>
          </div>

          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? "Saving…" : "Set password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
