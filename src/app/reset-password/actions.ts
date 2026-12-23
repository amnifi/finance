"use server";

import { APIError } from "better-auth/api";
import type { ActionResult } from "@/lib/actions";
import { auth } from "@/lib/auth";

const MIN_LENGTH = 8;
const MAX_LENGTH = 128;

/**
 * Sets the password a reset link was issued for. Public by nature: the token
 * is the credential, and the auth server checks it, consumes it and marks
 * the address verified (see `onPasswordReset` in `lib/auth.ts`).
 */
export async function setPasswordAction(input: {
  token: string;
  password: string;
}): Promise<ActionResult> {
  if (input.password.length < MIN_LENGTH) {
    return {
      ok: false,
      error: `Use at least ${MIN_LENGTH} characters.`,
    };
  }
  if (input.password.length > MAX_LENGTH) {
    return { ok: false, error: `Use at most ${MAX_LENGTH} characters.` };
  }
  try {
    await auth.api.resetPassword({
      body: { token: input.token, newPassword: input.password },
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof APIError && error.body?.code === "INVALID_TOKEN") {
      return {
        ok: false,
        error: "This link has expired or was already used. Ask for a new one.",
      };
    }
    console.error("[reset-password] failed", error);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}
