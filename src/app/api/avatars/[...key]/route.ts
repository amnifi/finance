import { auth } from "@/lib/auth";
import { getAvatarObject } from "@/lib/storage/s3";

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/avatars/[...key]">,
) {
  // /api/* is excluded from proxy.ts, so the session is checked here.
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const { key } = await ctx.params;
  const avatar = await getAvatarObject(`avatars/${key.join("/")}`);
  if (!avatar) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const headers = new Headers({
    "Content-Type": avatar.contentType,
    // Keys are unique per upload, so the bytes behind a URL never change.
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  });
  if (avatar.contentLength !== undefined) {
    headers.set("Content-Length", String(avatar.contentLength));
  }
  return new Response(avatar.body, { headers });
}
