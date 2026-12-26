import { useEffect, useRef } from "react";
import { focusLost, nextToFocus } from "./statement-view";

/**
 * After a row is deleted, puts focus on a neighbour's button, or on the
 * list’s fallback when empty. Rows carry `data-row`, the fallback `data-fallback`.
 */
export function useNeighbourFocus(ids: string[]) {
  const root = useRef<HTMLElement>(null);
  const removed = useRef<{ id: string; before: string[] } | null>(null);

  useEffect(() => {
    const gone = removed.current;
    if (!gone || ids.includes(gone.id)) return;
    removed.current = null;
    const next = nextToFocus(gone.before, gone.id, ids);
    // After the dialog, which leaves with its row, has let go of focus.
    window.setTimeout(() => {
      if (!focusLost()) return;
      root.current
        ?.querySelector<HTMLElement>(
          next ? `[data-row="${next}"] :is(button, a)` : "[data-fallback]",
        )
        ?.focus();
    });
  });

  /** Call as the delete starts: the row may be gone before it answers. */
  const removing = (id: string) => {
    removed.current = { id, before: ids };
  };
  return { root, removing };
}
