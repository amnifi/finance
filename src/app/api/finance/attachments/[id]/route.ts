import { requireApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { openBill } from "@/lib/finance/attachments";

/**
 * Streams a bill back for preview or download. Only the bill's owner may read
 * it: `openBill` is scoped to the signed-in user, and family members never
 * see attachments, even on an account shared with them.
 *
 * The content type is the one sniffed from the bytes at upload and only ever
 * a PDF or an image, and `nosniff` stops the browser second-guessing it, so
 * a bill can't be turned into a page running on this origin.
 */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/finance/attachments/[id]">,
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await requireApp(session.user, "finance", "finance.attachment.read"))) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  const ownerId = session.user.id;
  const { id } = await ctx.params;

  const bill = await openBill(ownerId, id);
  if (!bill) return Response.json({ error: "not_found" }, { status: 404 });
  if (!bill.body) {
    return Response.json({ error: "unavailable" }, { status: 503 });
  }

  const download = new URL(request.url).searchParams.has("download");
  const name = encodeURIComponent(bill.attachment.fileName);
  return new Response(bill.body, {
    headers: {
      "Content-Type": bill.attachment.contentType,
      "Content-Length": String(bill.attachment.sizeBytes),
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${name}`,
      // A bill never changes behind its id; private because it is someone's.
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
