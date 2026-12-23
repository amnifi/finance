"use client";

import { Users } from "lucide-react";
import { createContext, useContext, useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import type { FamilyScope } from "@/lib/finance/family-scope";
import type { ScopeChoice } from "@/lib/finance/scope";
import type { AccountGrant } from "@/lib/finance/sharing";
import { cn } from "@/lib/utils";
import {
  type ShareLevel,
  setAccountDefaultScope,
  setAccountShare,
} from "../scope-actions";

/** The family and what each account is shared as, for the Accounts page. */
export const SharingContext = createContext<{
  family: FamilyScope | null;
  grants: Record<string, AccountGrant[]>;
}>({ family: null, grants: {} });

export function useSharing() {
  return useContext(SharingContext);
}

const LEVELS: { value: ShareLevel; label: string; hint: string }[] = [
  { value: "hidden", label: "Hidden", hint: "They can't see this account." },
  {
    value: "view",
    label: "Can see",
    hint: "They see its name and the spending you share.",
  },
  {
    value: "use",
    label: "Can use",
    hint: "They can also add spending on it for you to approve.",
  },
];

export const ACCOUNT_DEFAULTS: {
  value: ScopeChoice | "follow";
  label: string;
}[] = [
  { value: "follow", label: "Follow my setting" },
  { value: "family", label: "Family" },
  { value: "personal", label: "Personal" },
];

type Level = ShareLevel;
type Row = { level: Level; showBalance: boolean };

/**
 * One account's sharing controls: whether its new spending defaults to Family
 * or Personal, and, for each person given, how much of it they can see or use
 * and whether they see its actual balance. Every change saves at once through
 * the same actions. Used in the Accounts sheet and in the family setup flow.
 */
export function AccountSharingFields({
  accountId,
  members,
  defaultScope,
  grants,
}: {
  accountId: string;
  members: { id: string; name: string }[];
  defaultScope: ScopeChoice | null;
  grants: AccountGrant[];
}) {
  const [pending, startTransition] = useTransition();
  const [scope, setScope] = useState<ScopeChoice | "follow">(
    defaultScope ?? "follow",
  );
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(
      grants.map((g) => [
        g.granteeId,
        { level: g.level, showBalance: g.showBalance },
      ]),
    ),
  );

  function save(
    run: () => ReturnType<typeof setAccountShare>,
    apply: () => void,
  ) {
    startTransition(async () => {
      const result = await run();
      if (!result.ok) {
        toast.add({ type: "error", title: result.error });
        return;
      }
      apply();
      toast.add({ type: "success", title: "Sharing saved" });
    });
  }

  return (
    <>
      <fieldset className="min-w-0 space-y-1.5" disabled={pending}>
        <legend className="mb-1.5 text-xs font-semibold">
          New spending on this account is
        </legend>
        <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-muted p-1">
          {ACCOUNT_DEFAULTS.map((option) => (
            <label
              key={option.value}
              className="flex h-11 cursor-pointer items-center justify-center rounded-lg px-1 text-center text-xs font-medium leading-tight text-muted-foreground transition-colors has-checked:bg-background has-checked:text-foreground has-checked:shadow-soft has-focus-visible:ring-2 has-focus-visible:ring-ring"
            >
              <input
                type="radio"
                value={option.value}
                checked={scope === option.value}
                onChange={() =>
                  startTransition(async () => {
                    const result = await setAccountDefaultScope(
                      accountId,
                      option.value === "follow" ? null : option.value,
                    );
                    if (!result.ok) {
                      toast.add({ type: "error", title: result.error });
                      return;
                    }
                    setScope(option.value);
                  })
                }
                className="sr-only"
              />
              {option.label}
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          It only preselects the choice; you can still change it on each
          transaction.
        </p>
      </fieldset>

      <div className="space-y-3">
        <h3 className="text-xs font-semibold">Who can use this account</h3>
        {members.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No one else is in your family yet.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {members.map((person) => {
              const row = rows[person.id] ?? {
                level: "hidden" as const,
                showBalance: false,
              };
              const labelId = `${accountId}-${person.id}`;
              return (
                <li key={person.id} className="space-y-3 p-3">
                  <div className="flex items-center justify-between gap-3">
                    <Label
                      htmlFor={`${labelId}-level`}
                      className="min-w-0 truncate text-sm"
                    >
                      {person.name}
                    </Label>
                    <select
                      id={`${labelId}-level`}
                      value={row.level}
                      disabled={pending}
                      onChange={(event) => {
                        const level = event.target.value as Level;
                        save(
                          () =>
                            setAccountShare(accountId, person.id, { level }),
                          () =>
                            setRows((current) => ({
                              ...current,
                              [person.id]: {
                                level,
                                // A hidden account shows no balance.
                                showBalance:
                                  level === "hidden" ? false : row.showBalance,
                              },
                            })),
                        );
                      }}
                      className="h-11 shrink-0 rounded-lg border border-input bg-card px-3 text-sm sm:h-9"
                    >
                      {LEVELS.map((level) => (
                        <option key={level.value} value={level.value}>
                          {level.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {LEVELS.find((l) => l.value === row.level)?.hint}
                  </p>
                  <div
                    className={cn(
                      "flex min-h-11 items-center justify-between gap-3",
                      row.level === "hidden" && "opacity-50",
                    )}
                  >
                    <Label htmlFor={`${labelId}-balance`} className="text-sm">
                      Show actual balance
                    </Label>
                    <Switch
                      id={`${labelId}-balance`}
                      checked={row.showBalance}
                      disabled={pending || row.level === "hidden"}
                      onCheckedChange={(showBalance) =>
                        save(
                          () =>
                            setAccountShare(accountId, person.id, {
                              level: row.level,
                              showBalance,
                            }),
                          () =>
                            setRows((current) => ({
                              ...current,
                              [person.id]: { ...row, showBalance },
                            })),
                        )
                      }
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs text-pretty text-muted-foreground">
          Changes in an account&apos;s balance can reveal spending you keep
          personal. Turn on the balance only for people you are happy to show it
          to.
        </p>
      </div>
    </>
  );
}

/** One account's sharing in a dialog, for the Accounts page. */
export function AccountSharingDialog({
  accountId,
  accountName,
  defaultScope,
  trigger,
}: {
  accountId: string;
  accountName: string;
  defaultScope: ScopeChoice | null;
  trigger: React.ReactElement;
}) {
  const { family, grants } = useSharing();
  if (!family) return null;

  return (
    <Dialog>
      <DialogTrigger render={trigger} />
      <DialogContent className="rounded-2xl shadow-lift sm:max-w-lg">
        <div className="flex items-start gap-3 pr-8">
          <IconTile icon={Users} tone="brand" size="md" />
          <DialogHeader className="min-w-0 flex-1 pt-0.5">
            <DialogTitle className="text-lg font-semibold text-balance">
              Family sharing
            </DialogTitle>
            <DialogDescription>
              {accountName} · {family.familyName}
            </DialogDescription>
          </DialogHeader>
        </div>
        <AccountSharingFields
          accountId={accountId}
          members={family.members}
          defaultScope={defaultScope}
          grants={grants[accountId] ?? []}
        />
      </DialogContent>
    </Dialog>
  );
}
