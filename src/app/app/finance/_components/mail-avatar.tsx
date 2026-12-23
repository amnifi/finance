import { ribbonStyle } from "@/lib/ribbon";
import { cn } from "@/lib/utils";

/**
 * A sender's or mailbox's initial on a ribbon-coloured tile. Pass the mailbox
 * `id` so a mailbox keeps one ribbon colour everywhere; senders fall back to
 * their name.
 */
export function MailAvatar({
  label,
  id,
  className,
}: {
  label: string;
  id?: string;
  className?: string;
}) {
  const initial =
    label
      .trim()
      .replace(/^["'<]+/, "")
      .charAt(0) || "?";
  return (
    <span
      aria-hidden="true"
      style={ribbonStyle(id ?? label)}
      className={cn(
        "inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-(--ribbon)/12 text-sm font-semibold text-(--ribbon) uppercase",
        className,
      )}
    >
      {initial}
    </span>
  );
}
