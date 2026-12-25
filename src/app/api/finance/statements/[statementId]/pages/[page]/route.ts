import { requireApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { statementPage } from "@/lib/finance/statement-preview";

/**
 * One page of a statement's PDF as a picture, with the number of pages in
 * `X-Page-Count`. Only its owner may see it: it shows full names and account
 * numbers. The password that opens it never leaves the server, and nothing may
 * keep the answer.
 */

const PRIVATE = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const refuse = (status: number, error: string) =>
  Response.json({ error }, { status, headers: PRIVATE });

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/finance/statements/[statementId]/pages/[page]">,
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return refuse(401, "Sign in again to see this PDF.");
  if (!(await requireApp(session.user, "finance", "finance.statement.view"))) {
    return refuse(403, "You don't have access to Finance.");
  }
  const { statementId, page } = await ctx.params;
  const number = /^\d{1,3}$/.test(page) ? Number(page) : 0;
  const drawn = await statementPage(session.user.id, statementId, number);
  if (!drawn.ok) return refuse(drawn.status, drawn.error);
  return new Response(Buffer.from(drawn.png), {
    headers: {
      ...PRIVATE,
      "Content-Type": "image/png",
      "X-Page-Count": String(drawn.pages),
    },
  });
}
