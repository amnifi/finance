"use client";

import {
  CircleAlert,
  Download,
  FileText,
  LoaderCircle,
  Paperclip,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { FinanceAttachment } from "@/lib/db/schema/finance";
import {
  BILL_ACCEPT,
  BILL_CONTENT_TYPES,
  formatFileSize,
  isPreviewableImage,
} from "@/lib/finance/attachment-files";
import { cn } from "@/lib/utils";
import { discardBill } from "../actions";

export type BillFile = Pick<
  FinanceAttachment,
  "id" | "fileName" | "contentType" | "sizeBytes"
>;

/** What the uploader needs from the admin's bill upload settings. */
export type BillLimits = {
  enabled: boolean;
  maxFiles: number;
  maxFileSizeMb: number;
};

type Item = {
  key: string;
  /** Set once the server has stored it. */
  id?: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  status: "uploading" | "done" | "error";
  progress: number;
  error?: string;
  /** Already on the saved transaction, as opposed to dropped in just now. */
  saved: boolean;
  /** Object URL of a just-dropped file, so its preview needs no round trip. */
  localUrl?: string;
};

const billUrl = (id: string) => `/api/finance/attachments/${id}`;

function upload(
  file: File,
  onProgress: (percent: number) => void,
): Promise<{ ok: true; bill: BillFile } | { ok: false; error: string }> {
  // XHR rather than fetch: fetch still reports no upload progress.
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/finance/attachments");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      let data: { error?: string; failed?: string[] } & Partial<BillFile> = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 201 && data.id) {
        resolve({ ok: true, bill: data as BillFile });
      } else if (xhr.status === 429) {
        resolve({ ok: false, error: "Too many uploads. Wait a minute." });
      } else {
        resolve({ ok: false, error: data.error ?? "Upload failed." });
      }
    };
    xhr.onerror = () =>
      resolve({ ok: false, error: "Upload failed. Check your connection." });
    const body = new FormData();
    body.append("file", file);
    xhr.send(body);
  });
}

/**
 * Bills for one transaction: drop or pick files, watch them upload, tap one
 * to preview it. Each file is uploaded the moment it is added, and the ids of
 * the stored ones ride along with the transaction form as `attachmentIds`;
 * saving the form is what attaches them.
 */
export function BillUploader({
  bills,
  limits,
}: {
  bills: BillFile[];
  limits: BillLimits;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const guardRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<Item | null>(null);
  const [items, setItems] = useState<Item[]>(() =>
    bills.map((bill) => ({
      key: bill.id,
      ...bill,
      status: "done",
      progress: 100,
      saved: true,
    })),
  );

  const uploading = items.some((item) => item.status === "uploading");
  const kept = items.filter((item) => item.status !== "error");
  const maxBytes = limits.maxFileSizeMb * 1024 * 1024;

  // The form can't be submitted while a bill is still on its way, or the
  // transaction would save without it. A custom validity on a hidden field is
  // what makes the browser hold the submit and say why.
  useEffect(() => {
    guardRef.current?.setCustomValidity(
      uploading ? "Wait for the bills to finish uploading." : "",
    );
  }, [uploading]);

  // Object URLs hold the file in memory until revoked.
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  useEffect(
    () => () => {
      for (const item of itemsRef.current) {
        if (item.localUrl) URL.revokeObjectURL(item.localUrl);
      }
    },
    [],
  );

  function update(key: string, patch: Partial<Item>) {
    setItems((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  }

  function add(files: File[]) {
    setNotice(null);
    const room = limits.maxFiles - kept.length;
    if (room <= 0) {
      setNotice(`A transaction can have up to ${limits.maxFiles} bills.`);
      return;
    }
    if (files.length > room) {
      setNotice(
        `Only ${room} more ${room === 1 ? "bill fits" : "bills fit"}; the rest were left out.`,
      );
    }

    for (const file of files.slice(0, room)) {
      const key = crypto.randomUUID();
      // Checked here for a quick answer; the server checks again, and reads
      // the file's real type from its bytes rather than trusting this.
      const error = !(BILL_CONTENT_TYPES as readonly string[]).includes(
        file.type,
      )
        ? "Not a PDF or image."
        : file.size > maxBytes
          ? `Over ${limits.maxFileSizeMb}\u00a0MB.`
          : undefined;
      const item: Item = {
        key,
        fileName: file.name,
        contentType: file.type,
        sizeBytes: file.size,
        status: error ? "error" : "uploading",
        progress: 0,
        error,
        saved: false,
        localUrl: error ? undefined : URL.createObjectURL(file),
      };
      setItems((current) => [...current, item]);
      if (error) continue;

      upload(file, (progress) => update(key, { progress })).then((result) => {
        if (result.ok) {
          update(key, {
            ...result.bill,
            status: "done",
            progress: 100,
          });
        } else {
          update(key, { status: "error", error: result.error });
        }
      });
    }
  }

  function remove(item: Item) {
    setItems((current) => current.filter((i) => i.key !== item.key));
    if (item.localUrl) URL.revokeObjectURL(item.localUrl);
    // A bill on the saved transaction goes when the form is saved without
    // it; one dropped in just now is unclaimed and can go straight away.
    if (item.id && !item.saved) void discardBill(item.id);
  }

  if (!limits.enabled) {
    return (
      <div className="space-y-2">
        <Label className="text-xs font-semibold">Bills</Label>
        <p className="rounded-xl border border-dashed border-border px-3 py-2 text-xs text-muted-foreground text-pretty">
          Bill uploads are off until a site admin picks storage in Settings.
        </p>
        {bills.map((bill) => (
          <input
            key={bill.id}
            type="hidden"
            name="attachmentIds"
            value={bill.id}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={`${id}-input`} className="text-xs font-semibold">
          Bills
        </Label>
        <span className="text-xs text-muted-foreground tabular-nums">
          {kept.length} of {limits.maxFiles} · up to {limits.maxFileSizeMb}
          &nbsp;MB each
        </span>
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: the drop target; the button inside is the accessible way in */}
      <div
        onDragEnter={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) {
            setDragging(false);
          }
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          add(Array.from(event.dataTransfer.files));
        }}
        className={cn(
          "rounded-xl border-2 border-dashed px-2 py-1 transition-colors",
          dragging
            ? "border-primary bg-primary/5"
            : "border-border hover:border-muted-foreground/40",
        )}
      >
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={kept.length >= limits.maxFiles}
          className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <Upload className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-semibold text-foreground">Choose files</span>
            <span className="hidden sm:inline"> or drop them here</span>
          </span>
          <span className="shrink-0">PDF or image</span>
        </button>
        <input
          ref={inputRef}
          id={`${id}-input`}
          type="file"
          multiple
          accept={BILL_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            add(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
      </div>

      <input
        ref={guardRef}
        aria-hidden="true"
        tabIndex={-1}
        className="sr-only"
        value=""
        onChange={() => {}}
      />
      {items
        .filter((item) => item.status === "done" && item.id)
        .map((item) => (
          <input
            key={item.key}
            type="hidden"
            name="attachmentIds"
            value={item.id}
          />
        ))}

      {notice ? (
        <p
          role="status"
          className="flex items-center gap-1.5 text-xs text-warning"
        >
          <CircleAlert className="size-3.5 shrink-0" />
          {notice}
        </p>
      ) : null}

      {items.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
          {items.map((item) => (
            <BillTile
              key={item.key}
              item={item}
              onPreview={() => setPreview(item)}
              onRemove={() => remove(item)}
            />
          ))}
        </ul>
      ) : null}

      <BillPreview item={preview} onClose={() => setPreview(null)} />
    </div>
  );
}

function BillTile({
  item,
  onPreview,
  onRemove,
}: {
  item: Item;
  onPreview: () => void;
  onRemove: () => void;
}) {
  const src = item.localUrl ?? (item.id ? billUrl(item.id) : undefined);
  const image = isPreviewableImage(item.contentType);
  const failed = item.status === "error";

  return (
    <li
      className={cn(
        "relative overflow-hidden rounded-xl border",
        failed ? "border-destructive/40" : "border-border",
      )}
    >
      <button
        type="button"
        onClick={onPreview}
        disabled={failed || !src}
        aria-label={`Preview ${item.fileName}`}
        className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="flex aspect-[4/3] items-center justify-center bg-muted/40">
          {image && src && !failed ? (
            // biome-ignore lint/performance/noImgElement: an object URL or an authenticated route, neither of which next/image can optimise
            <img
              src={src}
              alt=""
              width={160}
              height={120}
              className="size-full object-cover"
              loading="lazy"
            />
          ) : failed ? (
            <CircleAlert className="size-6 text-destructive" />
          ) : (
            <FileText className="size-7 text-muted-foreground" />
          )}
        </span>
        <span className="block px-2 py-1.5">
          <span className="block truncate text-xs font-medium">
            {item.fileName}
          </span>
          <span
            className={cn(
              "block truncate text-xs",
              failed ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {failed
              ? item.error
              : item.status === "uploading"
                ? `Uploading ${item.progress}%`
                : formatFileSize(item.sizeBytes)}
          </span>
        </span>
      </button>

      {item.status === "uploading" ? (
        <span className="absolute inset-x-0 top-0 h-1 bg-muted">
          <span
            className="block h-full w-full origin-left bg-primary transition-transform"
            style={{ transform: `scaleX(${item.progress / 100})` }}
          />
        </span>
      ) : null}

      <button
        type="button"
        onClick={onRemove}
        disabled={item.status === "uploading"}
        aria-label={`Remove ${item.fileName}`}
        title="Remove"
        className="absolute top-1.5 right-1.5 flex size-8 items-center justify-center rounded-full bg-background/90 text-muted-foreground shadow-sm hover:text-destructive disabled:opacity-0"
      >
        {item.status === "uploading" ? (
          <LoaderCircle className="size-4 animate-spin" />
        ) : (
          <X className="size-4" />
        )}
      </button>
    </li>
  );
}

function BillPreview({
  item,
  onClose,
}: {
  item: Item | null;
  onClose: () => void;
}) {
  const src = item?.localUrl ?? (item?.id ? billUrl(item.id) : undefined);
  return (
    <Dialog
      open={Boolean(item && src)}
      onOpenChange={(open) => !open && onClose()}
    >
      <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-3xl">
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-center gap-2 truncate text-sm">
            <Paperclip className="size-4 shrink-0" />
            <span className="truncate">{item?.fileName}</span>
          </DialogTitle>
        </DialogHeader>
        {item && src ? (
          <div className="min-h-0 flex-1 overflow-auto rounded-xl bg-muted/40">
            {isPreviewableImage(item.contentType) ? (
              // biome-ignore lint/performance/noImgElement: see BillTile
              <img
                src={src}
                alt={item.fileName}
                decoding="async"
                className="mx-auto max-h-[70dvh] w-auto object-contain"
              />
            ) : (
              <iframe
                src={src}
                title={item.fileName}
                className="h-[70dvh] w-full"
              />
            )}
          </div>
        ) : null}
        {item?.id ? (
          <a
            href={`${billUrl(item.id)}?download`}
            className={cn(
              buttonVariants({ size: "sm", variant: "outline" }),
              "w-full gap-1.5 text-xs sm:w-auto sm:self-end",
            )}
          >
            <Download className="size-3.5" />
            Download
          </a>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
