"use client";

import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const OFFLINE = "The PDF couldn’t be loaded. Check your connection.";
/** Picture widths, as a share of the box they scroll in. */
const ZOOMS = [100, 150, 200, 300];

/**
 * The statement's PDF, page by page, as pictures the server draws. Closed
 * until asked for, since each page is fetched from Gmail again.
 */
export function StatementPages({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="surface overflow-hidden rounded-2xl"
    >
      <CollapsibleTrigger className="group/fold flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm font-semibold hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none focus-visible:ring-inset">
        PDF
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]/fold:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>{open ? <Pages id={id} /> : null}</CollapsibleContent>
    </Collapsible>
  );
}

type Shown = { page: number; src: string };

function Pages({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState<number | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [zoom, setZoom] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another try loads the same page again.
  useEffect(() => {
    const stop = new AbortController();
    setError(null);
    (async () => {
      const response = await fetch(
        `/api/finance/statements/${encodeURIComponent(id)}/pages/${page}`,
        { signal: stop.signal, cache: "no-store" },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        if (!stop.signal.aborted) setError(body?.error ?? OFFLINE);
        return;
      }
      const picture = await response.blob();
      if (stop.signal.aborted) return;
      setPages(Number(response.headers.get("X-Page-Count")) || 1);
      setShown({ page, src: URL.createObjectURL(picture) });
    })().catch(() => {
      if (!stop.signal.aborted) setError(OFFLINE);
    });
    return () => stop.abort();
  }, [id, page, tries]);

  // Let go of each picture once another replaces it or the section closes.
  const src = shown?.src;
  useEffect(() => {
    if (src) return () => URL.revokeObjectURL(src);
  }, [src]);

  const loading = !error && shown?.page !== page;
  return (
    <div className="space-y-3 border-t border-border/70 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft />
          </Button>
          <p
            aria-live="polite"
            className="min-w-24 text-center text-sm tabular-nums"
          >
            Page {page}
            {pages ? ` of ${pages}` : ""}
          </p>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label="Next page"
            disabled={pages === null || page >= pages}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label="Zoom out"
            disabled={zoom === 0}
            onClick={() => setZoom(zoom - 1)}
          >
            <ZoomOut />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label="Zoom in"
            disabled={zoom === ZOOMS.length - 1}
            onClick={() => setZoom(zoom + 1)}
          >
            <ZoomIn />
          </Button>
        </div>
      </div>
      {error ? (
        <div className="space-y-2">
          <InlineAlert tone="error">{error}</InlineAlert>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => setTries(tries + 1)}
          >
            Load again
          </Button>
        </div>
      ) : null}
      {loading ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner aria-hidden="true" />
          Opening page {page}…
        </p>
      ) : null}
      {shown && !error ? (
        <section
          aria-label="Page of the PDF"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must be reachable by keyboard.
          tabIndex={0}
          className="max-h-[80svh] overflow-auto rounded-xl border border-border/70 bg-white outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
        >
          {/* biome-ignore lint/performance/noImgElement: an object URL, which next/image can't optimise */}
          <img
            src={shown.src}
            alt={`Page ${shown.page} of the statement as the bank printed it`}
            style={{ width: `${ZOOMS[zoom]}%` }}
            className={cn("h-auto max-w-none", loading && "opacity-40")}
          />
        </section>
      ) : null}
    </div>
  );
}
