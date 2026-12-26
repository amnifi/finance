"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import type { StatementListItem } from "@/lib/finance/statement-queries";
import {
  deleteStatements,
  restoreStatements,
} from "../automation/statement-actions";
import { STATEMENTS_HREF } from "./mail-tabs";
import { attempt, deletedNotice, statementsText } from "./statement-view";

const KEPT =
  "Your transactions and balances don’t change, and transactions waiting for review stay.";

/** Deletes, then offers to take it back from the toast. */
async function remove(choice: Parameters<typeof deleteStatements>[0]) {
  const result = await attempt(() => deleteStatements(choice));
  if (!result.ok || !result.data) return result;
  const { ids, stillReading } = result.data;
  const toastId: string = toast.add({
    type: "success",
    ...deletedNotice(ids.length, stillReading),
    actionProps: {
      children: "Undo",
      onClick: async () => {
        toast.close(toastId);
        const undone = await attempt(() => restoreStatements({ ids }));
        toast.add(
          undone.ok
            ? {
                type: "success",
                title: `${statementsText(ids.length)} restored`,
              }
            : { type: "error", title: undone.error },
        );
      },
    },
  });
  return result;
}

/** The bin on a statement's row, or the labelled button on its own page. */
export function DeleteStatement({
  statement,
  named,
  onPage = false,
}: {
  statement: Pick<StatementListItem, "id">;
  /** The statement in words: its account and period. */
  named: string;
  onPage?: boolean;
}) {
  const router = useRouter();
  return (
    <ConfirmDialog
      trigger={
        onPage ? (
          <Button variant="ghost" className="min-h-11 gap-1.5 text-destructive">
            <Trash2 />
            Delete
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={`Delete: ${named}`}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 />
          </Button>
        )
      }
      tone="destructive"
      title="Delete this statement?"
      description={
        <span className="wrap-anywhere">
          {named}. {KEPT}
        </span>
      }
      confirmLabel="Delete"
      action={async () => {
        const result = await remove({ ids: [statement.id] });
        // Its page has nothing left to show.
        if (result.ok && onPage) router.replace(STATEMENTS_HREF);
        return result;
      }}
    />
  );
}

export function DeleteAllStatements({ total }: { total: number }) {
  return (
    <ConfirmDialog
      trigger={
        <Button
          variant="ghost"
          size="sm"
          aria-label="Delete all statements"
          className="min-h-11 gap-1.5 text-destructive"
        >
          <Trash2 />
          Delete all
        </Button>
      }
      tone="destructive"
      title={`Delete ${statementsText(total)}?`}
      description={`This covers every page of the list. ${KEPT} Any still being read are left.`}
      confirmLabel="Delete all"
      action={() => remove({ all: true })}
    />
  );
}
