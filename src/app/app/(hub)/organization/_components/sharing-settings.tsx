"use client";

import { Share2 } from "lucide-react";
import Link from "next/link";
import { useOptimistic, useState, useTransition } from "react";
import { ACCOUNT_DEFAULTS } from "@/app/app/finance/_components/account-sharing";
import { FamilyDefaultPicker } from "@/app/app/finance/_components/family-default-picker";
import {
  setAccountDefaultScope,
  setFamilyDefault,
} from "@/app/app/finance/scope-actions";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { InlineAlert } from "@/components/ui/inline-alert";
import { toast } from "@/components/ui/toast";
import type { FinanceFamilyDefault } from "@/lib/db/schema/finance";
import type { ScopeChoice } from "@/lib/finance/scope";

type AccountRow = {
  id: string;
  name: string;
  defaultScope: ScopeChoice | null;
};

/** What "Follow my setting" currently means, shown so nobody has to scroll
 * back up to the New spending picker to find out. */
const FOLLOW_HINT: Record<FinanceFamilyDefault, string> = {
  family: "Family",
  personal: "Personal",
  ask: "Ask each time",
};

/**
 * One account's default as a compact row: name on the left, a small button
 * group on the right that wraps under the name on a narrow phone. All three
 * choices stay visible, so an override is one tap and easy to spot, without
 * the full-width control per account that made long lists hard to scan.
 */
function AccountDefault({
  account,
  familyDefault,
}: {
  account: AccountRow;
  familyDefault: FinanceFamilyDefault;
}) {
  const [scope, setScope] = useState<ScopeChoice | "follow">(
    account.defaultScope ?? "follow",
  );
  const [optimistic, setOptimistic] = useOptimistic(scope);
  const [pending, startTransition] = useTransition();
  const follow = `Follow my setting (${FOLLOW_HINT[familyDefault]})`;
  const labelFor = (value: ScopeChoice | "follow") =>
    value === "follow"
      ? follow
      : (ACCOUNT_DEFAULTS.find((option) => option.value === value)?.label ??
        value);

  function change(next: ScopeChoice | "follow") {
    if (next === scope) return;
    startTransition(async () => {
      setOptimistic(next);
      const result = await setAccountDefaultScope(
        account.id,
        next === "follow" ? null : next,
      );
      if (!result.ok) {
        toast.add({ type: "error", title: result.error });
        return;
      }
      setScope(next);
      toast.add({ type: "success", title: "Sharing saved" });
    });
  }

  return (
    <li className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2">
      <p className="min-w-0 flex-1 basis-32 truncate text-sm font-medium">
        {account.name}
      </p>
      <ButtonGroup aria-label={`New spending on ${account.name}`}>
        {ACCOUNT_DEFAULTS.map((option) => {
          const selected = optimistic === option.value;
          return (
            <Button
              key={option.value}
              type="button"
              size="sm"
              variant={selected ? "secondary" : "outline"}
              aria-pressed={selected}
              title={labelFor(option.value)}
              disabled={pending}
              onClick={() => change(option.value)}
              className={selected ? "font-semibold" : "text-muted-foreground"}
            >
              {option.value === "follow" ? "My setting" : option.label}
            </Button>
          );
        })}
      </ButtonGroup>
    </li>
  );
}

/**
 * The caller's own sharing settings on the Family page: how new spending is
 * marked by default, and each account's own default. Every change saves at
 * once through the actions the Finance screens use.
 */
export function SharingSettings({
  familyDefault,
  accounts,
  sharingEnabled = true,
}: {
  familyDefault: FinanceFamilyDefault;
  accounts: AccountRow[];
  /** False while Family sharing is off: edits are kept for when it's on. */
  sharingEnabled?: boolean;
}) {
  const [stored, setStored] = useState(familyDefault);
  const [choice, setChoice] = useState(familyDefault);
  // Follow the stored value when a save elsewhere revalidates this page.
  if (stored !== familyDefault) {
    setStored(familyDefault);
    setChoice(familyDefault);
  }
  const [pending, startTransition] = useTransition();

  function pick(next: FinanceFamilyDefault) {
    const before = choice;
    setChoice(next);
    startTransition(async () => {
      const result = await setFamilyDefault(next);
      if (!result.ok) {
        setChoice(before);
        toast.add({ type: "error", title: result.error });
        return;
      }
      toast.add({ type: "success", title: "Family default saved" });
    });
  }

  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={Share2} tone="brand" />
        <div className="min-w-0 space-y-1">
          <CardTitle>My sharing settings</CardTitle>
          <CardDescription className="text-pretty">
            Only your own confirmed spending is ever shared, and you can change
            any single transaction later.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {sharingEnabled ? null : (
          <InlineAlert tone="info">
            Family sharing is off, so nothing is shared right now. These
            settings take effect when sharing is on.
          </InlineAlert>
        )}
        <div className="space-y-2">
          <h3 className="text-xs font-semibold">New spending</h3>
          <FamilyDefaultPicker
            value={choice}
            onChange={pick}
            disabled={pending}
            name="myFamilyDefault"
          />
        </div>
        <div className="space-y-2">
          <div className="space-y-0.5">
            <h3 className="text-xs font-semibold">Account defaults</h3>
            <p className="text-xs text-muted-foreground text-pretty">
              Make one account always Family or always Personal, whatever your
              setting above says.
            </p>
          </div>
          {accounts.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              You have no accounts yet. Add one in Finance and set its default
              here.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {accounts.map((account) => (
                <AccountDefault
                  key={account.id}
                  account={account}
                  familyDefault={choice}
                />
              ))}
            </ul>
          )}
          <Link
            href="/app/finance/accounts"
            className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Manage who can see each account
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
