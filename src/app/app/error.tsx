"use client";

import { TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import { AlertAction } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { InlineAlert } from "@/components/ui/inline-alert";

export default function AppError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <section
      aria-labelledby="error-title"
      className="flex min-h-[50vh] items-center justify-center p-6"
    >
      <Empty className="max-w-md">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <TriangleAlert />
          </EmptyMedia>
          <EmptyTitle id="error-title" role="heading" aria-level={1}>
            Something went wrong
          </EmptyTitle>
        </EmptyHeader>
        <EmptyContent className="max-w-none">
          <InlineAlert tone="error">
            {error.message || "An unexpected error occurred."}
            {error.message ? (
              <AlertAction>
                <CopyButton value={error.message} label="Copy error" />
              </AlertAction>
            ) : null}
          </InlineAlert>
          <Button onClick={() => retry()}>Try again</Button>
        </EmptyContent>
      </Empty>
    </section>
  );
}
