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

export const automationPage = z.object({
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

// Reduce the page before serialization so the assistant receives valid JSON.
export function pageAutomation<T>(
  input: z.infer<typeof automationPage>,
  total: number,
  select: (start: number, end: number) => T,
) {
  const start = input.offset ?? 0;
  let end = Math.min(start + (input.limit ?? 10), total);
  while (true) {
    const page = {
      ...select(start, end),
      more: end < total,
      nextOffset: end < total ? end : null,
    };
    if (JSON.stringify(page).length <= RESULT_MAX) return page;
    if (end <= start + 1)
      throw new ToolError(
        "This item exceeds the response limit. Review it in Automation.",
      );
    end--;
  }
}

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
