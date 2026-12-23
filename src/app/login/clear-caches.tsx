"use client";

import { useEffect } from "react";

/**
 * Empties the browser's Cache Storage whenever the login page loads. Reaching
 * it means there is no live session (a signed-in visitor is redirected to
 * /app), so anything cached from an earlier one, such as on a shared device
 * whose session expired without a sign-out, is dropped. Serwist's precache,
 * which holds only the public offline page, is kept.
 */
export function ClearCaches() {
  useEffect(() => {
    if (typeof caches === "undefined") return;
    void caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => !/precache/i.test(name))
            .map((name) => caches.delete(name)),
        ),
      );
  }, []);
  return null;
}
