import { ChevronDown, Share2 } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { AccountSharingFields } from "@/app/app/finance/_components/account-sharing";
import { IconTile } from "@/components/brand/primitives";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { InlineAlert } from "@/components/ui/inline-alert";
import type { ScopeChoice } from "@/lib/finance/scope";
import type { AccountGrant } from "@/lib/finance/sharing";

export type ShareAccount = {
  id: string;
  name: string;
  defaultScope: ScopeChoice | null;
  grants: AccountGrant[];
};

/** Step 4: each Finance account's default and who in the family may see or
 * use it. Every control saves as it is changed, so Continue only moves on. */
export function ShareStep({
  accounts,
  members,
  sharingOff = false,
}: {
  accounts: ShareAccount[];
  members: { id: string; name: string }[];
  /** Family sharing is off: these choices apply once it is turned on. */
  sharingOff?: boolean;
}) {
  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={Share2} tone="brand" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Share accounts</CardTitle>
          <CardDescription className="text-pretty">
            Optional. Choose who in your family can see or use each of your
            accounts. Nothing is shared until you say so.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {sharingOff ? (
          <InlineAlert tone="info">
            Family sharing is off, so these choices apply once you turn it on.
          </InlineAlert>
        ) : null}
        {members.length === 0 ? (
          <p className="text-sm text-pretty text-muted-foreground">
            No one else has joined yet, so there’s no one to share with. You can
            do this later from{" "}
            <Link
              href={"/app/finance/accounts" as Route}
              className="font-medium text-foreground underline underline-offset-4"
            >
              Accounts
            </Link>
            , under Family sharing. Skip for now.
          </p>
        ) : accounts.length === 0 ? (
          <p className="text-sm text-pretty text-muted-foreground">
            You haven’t added any Finance accounts yet. Once you have, share
            them from{" "}
            <Link
              href={"/app/finance/accounts" as Route}
              className="font-medium text-foreground underline underline-offset-4"
            >
              Accounts
            </Link>
            .
          </p>
        ) : (
          <>
            <ul className="space-y-2">
              {accounts.map((account) => (
                <li key={account.id}>
                  <details className="group rounded-xl border border-border">
                    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 text-sm font-medium text-foreground [&::-webkit-details-marker]:hidden">
                      <span className="min-w-0 truncate">{account.name}</span>
                      <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="space-y-4 border-t border-border p-3">
                      <AccountSharingFields
                        accountId={account.id}
                        members={members}
                        defaultScope={account.defaultScope}
                        grants={account.grants}
                      />
                    </div>
                  </details>
                </li>
              ))}
            </ul>
            <p className="text-xs text-pretty text-muted-foreground">
              People you’ve only invited appear here once they accept.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
