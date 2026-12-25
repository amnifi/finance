import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import type { FinanceTool, ToolContext } from "./assistant-tools";

/**
 * What every tool module shares. It sits apart from assistant-tools.ts so that
 * a module the tool list imports (statement-tools.ts) can use these without
 * importing the list back, which would be a cycle.
 */

/** Results are cut to this many characters before the model reads them. */
export const RESULT_MAX = 16_000;

export const id = z.string().min(1).max(64);
export const month = z
  .string()
  .regex(/^\d{4}-\d{2}$/)
  .describe("YYYY-MM");

/** Minor units to the rupee figure the model reads. */
export const toRupees = (minor: number | null | undefined) =>
  minor == null ? null : minor / 100;

/** An action's answer, as the model reads it. */
export async function result<T>(action: Promise<ActionResult<T>>, ok: string) {
  const answer = await action;
  if (!answer.ok) throw new ToolError(answer.error);
  return {
    ok: true,
    message: ok,
    ...(answer.data ? { data: answer.data } : {}),
  };
}

export class ToolError extends Error {}

export function tool<S extends z.ZodObject>(
  definition: Omit<FinanceTool, "input" | "run"> & {
    input: S;
    run: (input: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
  },
): FinanceTool {
  return definition as unknown as FinanceTool;
}
