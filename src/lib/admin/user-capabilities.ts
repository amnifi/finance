import { eq } from "drizzle-orm";
import type { ActionResult } from "@/lib/actions";
import { ADMIN_DENIED_ERROR, requireSiteAdmin } from "@/lib/admin/guard";
import { isSiteAdmin } from "@/lib/admin/roles";
import { recordAudit } from "@/lib/audit";
import { setCapability } from "@/lib/capabilities";
import { db } from "@/lib/db";
import { user as userTable } from "@/lib/db/schema/auth";

/**
 * The logic behind the admin's "Can create a family" switch, kept out of the
 * "use server" file so the assistant and MCP tool run exactly what the page
 * runs: the same site-admin check, validation and audit entry.
 */

/**
 * Allows or forbids `userId` from creating a family. A site admin always may,
 * so editing one is refused instead of writing a row that would never be read.
 * It gates creating only: membership and ownership are untouched.
 */
export async function setFamilyCreation(
  userId: string,
  allowed: unknown,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.set_family_creation");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  if (typeof allowed !== "boolean") {
    return { ok: false, error: "Invalid selection." };
  }

  const [target] = await db
    .select({ role: userTable.role })
    .from(userTable)
    .where(eq(userTable.id, userId));
  if (!target) return { ok: false, error: "That account no longer exists." };
  if (isSiteAdmin(target.role)) {
    return { ok: false, error: "Admins can always create a family." };
  }

  try {
    await setCapability(userId, "family.create", allowed, admin.id);
    await recordAudit({
      actorType: "user",
      actorId: admin.id,
      userId,
      action: "admin.user.capability_changed",
      targetType: "user",
      targetId: userId,
      metadata: { capability: "family.create", allowed },
    });
  } catch (error) {
    console.error("[admin] setFamilyCreation failed", error);
    return { ok: false, error: "Something went wrong. Try again." };
  }
  return { ok: true };
}
