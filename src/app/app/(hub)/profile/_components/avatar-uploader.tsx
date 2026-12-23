"use client";

import { ImageUp, Loader2, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import {
  removeProfileAvatar,
  uploadProfileAvatar,
} from "@/app/app/(hub)/profile/actions";
import { IconTile } from "@/components/brand/primitives";
import {
  Dropzone,
  DropzoneContent,
  DropzoneEmptyState,
} from "@/components/kibo-ui/dropzone";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InlineAlert } from "@/components/ui/inline-alert";
import { toast } from "@/components/ui/toast";
import { initials } from "@/lib/initials";

export function AvatarUploader({
  name,
  email,
  image,
}: {
  name: string;
  email: string;
  image: string | null;
}) {
  const [currentImage, setCurrentImage] = useState(image);
  const [uploadPending, startUpload] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const pending = uploadPending;

  function handleDrop(files: File[]) {
    const file = files[0];
    if (!file) return;

    setError(null);
    startUpload(async () => {
      const formData = new FormData();
      formData.append("file", file);
      try {
        const result = await uploadProfileAvatar(formData);
        if (result.ok) {
          setCurrentImage(result.data.image);
          toast.add({ type: "success", title: "Photo updated." });
        } else {
          setError(result.error);
          toast.add({ type: "error", title: result.error });
        }
      } catch {
        const message = "Upload failed. Please try again.";
        setError(message);
        toast.add({ type: "error", title: message });
      }
    });
  }

  async function handleRemove() {
    setError(null);
    try {
      const result = await removeProfileAvatar();
      if (result.ok) {
        setCurrentImage(null);
        return { ok: true as const };
      }
      return result;
    } catch {
      return {
        ok: false as const,
        error: "Couldn’t remove your photo. Please try again.",
      };
    }
  }

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center sm:gap-5">
      <Avatar size="lg" className="size-20 shrink-0 sm:size-24">
        {currentImage ? <AvatarImage src={currentImage} alt={name} /> : null}
        <AvatarFallback className="bg-primary/10 text-lg font-bold text-primary">
          {initials(name, email)}
        </AvatarFallback>
      </Avatar>

      <div className="w-full min-w-0 flex-1 space-y-2">
        <p className="sr-only" role="status" aria-live="polite">
          {uploadPending ? "Uploading…" : ""}
        </p>
        <Dropzone
          accept={{
            "image/png": [],
            "image/jpeg": [],
            "image/webp": [],
            "image/gif": [],
          }}
          maxFiles={1}
          maxSize={5 * 1024 * 1024}
          disabled={pending}
          onDrop={handleDrop}
          onError={(dropError) => setError(dropError.message)}
          className="min-h-28 rounded-2xl border-2 border-dashed border-border bg-muted/30 p-4 whitespace-normal shadow-none hover:border-primary/40 hover:bg-primary/5 dark:border-border dark:bg-muted/20 dark:hover:bg-primary/10"
        >
          <DropzoneEmptyState>
            <div className="flex flex-col items-center justify-center gap-2 text-center">
              {uploadPending ? (
                <>
                  <IconTile
                    icon={Loader2}
                    tone="violet"
                    size="md"
                    className="[&_svg]:animate-spin"
                  />
                  <p className="text-xs font-semibold text-foreground">
                    Uploading…
                  </p>
                </>
              ) : (
                <>
                  <IconTile icon={ImageUp} tone="violet" size="md" />
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-foreground">
                      Upload a profile picture
                    </p>
                    <p className="text-xs leading-relaxed font-normal text-muted-foreground">
                      Drag and drop, or click to browse. PNG, JPEG, WebP, or
                      GIF, up to 5 MB.
                    </p>
                  </div>
                </>
              )}
            </div>
          </DropzoneEmptyState>
          <DropzoneContent />
        </Dropzone>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {error ? (
            <InlineAlert tone="error" className="w-full sm:w-auto">
              {error}
            </InlineAlert>
          ) : (
            <span />
          )}
          {currentImage ? (
            <ConfirmDialog
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  className="gap-1.5 text-xs text-muted-foreground hover:text-destructive "
                >
                  <Trash2 className="size-3.5" />
                  Remove photo
                </Button>
              }
              title="Remove your photo?"
              description="Your profile picture is deleted and your initials are shown instead."
              confirmLabel="Remove"
              tone="destructive"
              successMessage="Photo removed."
              action={handleRemove}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
