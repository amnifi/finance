import { recordAudit } from "@/lib/audit";
import { auth } from "@/lib/auth";
import { requireFinanceAccess } from "@/lib/finance/access";
import {
  cleanBillFileName,
  sniffBillType,
} from "@/lib/finance/attachment-files";
import {
  billDestinations,
  storeBill,
  sweepUnclaimedBills,
} from "@/lib/finance/attachments";
import { consumeRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { maxFileSizeBytes } from "@/lib/settings/bill-uploads";
import { getBillUploadSettings } from "@/lib/settings/store";

/** Room for the multipart envelope around the file itself. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

function fail(status: number, error: string) {
  return Response.json({ error }, { status });
}

/**
 * Parses the multipart body, giving up as soon as more than `limit` bytes
 * have arrived. Content-Length is only the client's word and may be absent
 * (chunked uploads), so the count is kept while reading rather than letting
 * formData() buffer whatever is sent.
 */
async function readLimitedForm(
  request: Request,
  limit: number,
): Promise<FormData | "too-large" | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) {
        await reader.cancel().catch(() => {});
        return "too-large";
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const body = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(body, {
    headers: { "content-type": request.headers.get("content-type") ?? "" },
  })
    .formData()
    .catch(() => null);
}

/**
 * Uploads one bill, as the transaction dialog drops it in, before the
 * transaction is saved. A route handler rather than a server action: server
 * actions share one body limit sized for avatars, and this one is the
 * admin's to set. The response is the stored bill, still unclaimed; saving
 * the transaction is what attaches it.
 */
export async function POST(request: Request) {
  // /api/* is excluded from proxy.ts, so the session is checked here.
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return fail(401, "Sign in again to upload.");
  const access = await requireFinanceAccess(
    session.user,
    "finance.attachment.upload",
  );
  if (!access) return fail(403, "You don't have permission to do that.");

  const limit = await consumeRateLimit(
    `finance-bill-upload:${session.user.id}`,
    60,
    60,
  );
  if (!limit.allowed) return rateLimitResponse(limit);

  const settings = await getBillUploadSettings();
  const destinations = await billDestinations(settings);
  if (destinations.length === 0) {
    return fail(409, "Bill uploads aren't set up yet. Ask a site admin.");
  }

  const maxBytes = maxFileSizeBytes(settings);
  const tooLarge = `Each file can be up to ${settings.maxFileSizeMb} MB.`;
  const maxBody = maxBytes + MULTIPART_OVERHEAD_BYTES;
  // Refused before the body is read when the client says it is too big.
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > maxBody) return fail(413, tooLarge);

  // And cut off mid-read when it says nothing, or says less than it sends.
  const form = await readLimitedForm(request, maxBody);
  if (form === "too-large") return fail(413, tooLarge);
  const file = form?.get("file");
  if (!(file instanceof File)) return fail(400, "Choose a file to upload.");
  if (file.size === 0) return fail(400, "That file is empty.");
  if (file.size > maxBytes) return fail(413, tooLarge);

  const body = new Uint8Array(await file.arrayBuffer());
  const contentType = sniffBillType(body);
  if (!contentType) {
    return fail(415, "Bills can be PDF, PNG, JPEG, WebP or GIF files.");
  }

  const stored = await storeBill({
    ownerId: access.ownerId,
    uploadedBy: session.user.id,
    destinations,
    fileName: cleanBillFileName(file.name, contentType),
    contentType,
    body,
  });
  if ("error" in stored) return fail(502, stored.error);

  await recordAudit({
    actorType: "user",
    actorId: session.user.id,
    userId: access.ownerId,
    action: "finance.attachment.uploaded",
    targetType: "finance_attachment",
    targetId: stored.id,
  });
  // Housekeeping rides on uploads: whoever is adding bills now clears the
  // ones they abandoned yesterday.
  await sweepUnclaimedBills(access.ownerId).catch((error) =>
    console.error("[finance] sweeping unclaimed bills failed", error),
  );

  return Response.json(stored, { status: 201 });
}
