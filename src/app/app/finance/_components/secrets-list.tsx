"use client";

import { KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { EmptyState, IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { removeSecret } from "../mail/statement-actions";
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
    <section ref={root} aria-label="Secrets" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-48 flex-1 text-sm text-muted-foreground text-pretty">
          Passwords that open statement PDFs. A saved password can’t be viewed
          again.
        </p>
        <SecretDialog
          trigger={
            <Button data-fallback="" className="gap-1.5">
              <Plus />
              Add secret
            </Button>
          }
        />
      </div>
      {secrets.length === 0 ? (
        <EmptyState
          icon={KeyRound}
          title="No secrets yet"
          description="Save the password your bank puts on its statement PDFs, then choose it for that bank’s rule under Statements."
        />
      ) : (
        <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
          {secrets.map((secret) => (
            <li
              key={secret.id}
              data-row={secret.id}
              className="flex items-center gap-3 px-4 py-3"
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
                      className="text-muted-foreground"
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
                      className="text-muted-foreground"
                    >
                      <Trash2 />
                    </Button>
                  }
                  tone="destructive"
                  title={
                    <span className="wrap-anywhere">Delete {secret.name}?</span>
                  }
                  description="The saved password is removed for good."
                  confirmLabel="Delete"
                  successMessage="Secret deleted"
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
  );
}
