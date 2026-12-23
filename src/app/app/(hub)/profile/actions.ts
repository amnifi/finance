"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { type ActionResult, requireUser } from "@/lib/actions";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { user as userTable } from "@/lib/db/schema/auth";
import {
  avatarContentTypeExtension,
  deleteAvatar,
  uploadAvatar,
} from "@/lib/storage/s3";

export type { ActionResult };

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export async function uploadProfileAvatar(
  formData: FormData,
): Promise<ActionResult<{ image: string }>> {
  const user = await requireUser();

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return { ok: false, error: "No file provided." };
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return { ok: false, error: "Image must be 5MB or smaller." };
  }
  if (!avatarContentTypeExtension(file.type)) {
    return { ok: false, error: "Use a PNG, JPEG, WebP, or GIF image." };
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const image = await uploadAvatar(user.id, buffer, file.type);

  const previousImage = user.image;
  await db.update(userTable).set({ image }).where(eq(userTable.id, user.id));

  if (previousImage) {
    await deleteAvatar(user.id, previousImage);
  }

  await recordAudit({
    actorType: "user",
    actorId: user.id,
    userId: user.id,
    action: "profile.avatar.updated",
  });

  revalidatePath("/app/profile");
  revalidatePath("/app", "layout");
  return { ok: true, data: { image } };
}

export async function removeProfileAvatar(): Promise<ActionResult> {
  const user = await requireUser();

  await db
    .update(userTable)
    .set({ image: null })
    .where(eq(userTable.id, user.id));

  if (user.image) {
    await deleteAvatar(user.id, user.image);
  }

  await recordAudit({
    actorType: "user",
    actorId: user.id,
    userId: user.id,
    action: "profile.avatar.removed",
  });

  revalidatePath("/app/profile");
  revalidatePath("/app", "layout");
  return { ok: true };
}
