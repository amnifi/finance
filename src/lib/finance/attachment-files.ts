/**
 * What a bill may be, decided from the file's own bytes. The browser's
 * declared type is never trusted: the file is served back from this app's
 * origin, so a renamed HTML or SVG file must not come back out as one.
 * Only types every browser can preview inline are accepted.
 */

export const BILL_CONTENT_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export type BillContentType = (typeof BILL_CONTENT_TYPES)[number];

/** For the file picker's `accept`; the server re-checks the bytes regardless. */
export const BILL_ACCEPT = BILL_CONTENT_TYPES.join(",");

const EXTENSIONS: Record<BillContentType, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

function startsWith(bytes: Uint8Array, signature: number[], offset = 0) {
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

export function sniffBillType(bytes: Uint8Array): BillContentType | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "application/pdf"; // %PDF-
  }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif"; // GIF8
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && // RIFF
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8) // WEBP
  ) {
    return "image/webp";
  }
  return null;
}

export function isPreviewableImage(contentType: string): boolean {
  return contentType.startsWith("image/");
}

/**
 * A display name safe to store and to put in a header: no directories, no
 * control characters, bounded length, and the extension the bytes actually
 * have rather than the one the name claimed.
 */
export function cleanBillFileName(
  name: string,
  contentType: BillContentType,
): string {
  const base =
    name
      .split(/[\\/]/)
      .pop()
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
      ?.replace(/[\u0000-\u001f\u007f"]/g, "")
      .replace(/\.[^.]*$/, "")
      .trim()
      .slice(0, 100) || "bill";
  return `${base}.${EXTENSIONS[contentType]}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
