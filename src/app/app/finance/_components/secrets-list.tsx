"use client";

import { KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { EmptyState, IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { removeSecret } from "../automation/statement-actions";
import { MailHeader, mailActionClass } from "./mail-tabs";
import { SecretDialog } from "./secret-form";
import { attempt } from "./statement-view";
import { useNeighbourFocus } from "./use-neighbour-focus";

export type SecretRow = {
  id: string;
  name: string;
  /** Formatted on the server, in the finance zone. */
  lastUsed: string | null;
  usedBy: string[];
};

/** Saved statement passwords: their names and who uses them, never a value. */
export function SecretsList({ secrets }: { secrets: SecretRow[] }) {
  const { root, removing } = useNeighbourFocus(secrets.map((s) => s.id));
  return (
    <article ref={root} className="space-y-5">
      <MailHeader
        action={
          <SecretDialog
            trigger={
              <Button data-fallback="" className={mailActionClass}>
                <Plus />
                Add password
              </Button>
            }
          />
        }
      />
      <section aria-label="PDF passwords" className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold tracking-tight">
            PDF passwords
          </h2>
          <p className="text-sm text-muted-foreground">
            Saved passwords can be replaced, but never viewed.
          </p>
        </div>
        {secrets.length === 0 ? (
          <EmptyState
            icon={KeyRound}
            title="No saved passwords"
            description="Save the password your bank puts on its statement PDFs, then choose it for that bank’s statement rule."
          />
        ) : (
          <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
            {secrets.map((secret) => (
              <li
                key={secret.id}
                data-row={secret.id}
                className="flex items-center gap-2 px-3 py-4 sm:gap-3 sm:px-5"
              >
                <IconTile icon={KeyRound} tone="indigo" size="sm" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-semibold wrap-anywhere">
                    {secret.name}
                  </p>
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    {secret.usedBy.length > 0
                      ? `Used by ${secret.usedBy.join(", ")}`
                      : "Not used by any rule"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {secret.lastUsed
                      ? `Last used ${secret.lastUsed}`
                      : "Not used yet"}
                  </p>
                </div>
                <div className="-mr-2 flex shrink-0">
                  <SecretDialog
                    secret={secret}
                    trigger={
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${secret.name}`}
                        className="size-11 text-muted-foreground"
                      >
                        <Pencil />
                      </Button>
                    }
                  />
                  <ConfirmDialog
                    trigger={
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete ${secret.name}`}
                        className="size-11 text-muted-foreground"
                      >
                        <Trash2 />
                      </Button>
                    }
                    tone="destructive"
                    title={
                      <span className="wrap-anywhere">
                        Delete {secret.name}?
                      </span>
                    }
                    description="The saved password is removed for good."
                    confirmLabel="Delete"
                    successMessage="Password deleted"
                    action={() => {
                      removing(secret.id);
                      return attempt(() => removeSecret(secret.id));
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
