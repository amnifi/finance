"use client";

import { XIcon } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useNavigate } from "@/components/app-shell/nav-progress";
import { AlertAction } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";

/**
 * Dismissible `google_error` banner. Dismissing clears just that query
 * param client-side (no full navigation) — any other params on this route
 * are preserved, though today none coexist with `google_error` in practice.
 */
export function GoogleErrorAlert({ message }: { message: string }) {
  const navigate = useNavigate();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function dismiss() {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("google_error");
    const query = params.toString();
    navigate(query ? `${pathname}?${query}` : pathname, { replace: true });
  }

  return (
    <InlineAlert tone="error">
      {message}
      <AlertAction>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Dismiss"
          onClick={dismiss}
        >
          <XIcon className="size-3.5" />
        </Button>
      </AlertAction>
    </InlineAlert>
  );
}
