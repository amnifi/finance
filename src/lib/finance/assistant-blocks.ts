import { z } from "zod";

/**
 * Rich blocks the Finance assistant may put in a reply: a fenced code block
 * whose language is `ui-<kind>` and whose body is JSON. The app draws each
 * one (a chart, stat tiles, progress bars…); anything that fails to parse
 * stays a plain code block. Amounts are rupees, not paise.
 *
 * The prompt text below and the schemas are kept side by side so the model
 * is only ever told about shapes the app can draw.
 */

const format = z.enum(["inr", "number", "percent"]);
export type ValueFormat = z.infer<typeof format>;

const label = z.string().trim().min(1).max(80);
const text = z.string().trim().min(1).max(400);
const amount = z.number().finite();

const stats = z.object({
  title: label.optional(),
  items: z
    .array(
      z.object({
        label,
        value: amount,
        format: format.optional(),
        change: amount.optional(),
        changeLabel: label.optional(),
        changeAsPercent: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(6),
});

const chart = z.object({
  type: z.enum(["bar", "hbar", "line", "area", "pie", "donut"]),
  title: label.optional(),
  format: format.optional(),
  stacked: z.boolean().optional(),
  series: z.array(label).min(1).max(5).optional(),
  data: z
    .array(z.record(z.string(), z.union([z.string(), z.number()])))
    .min(1)
    .max(60),
});

const progress = z.object({
  title: label.optional(),
  format: format.optional(),
  items: z
    .array(z.object({ label, value: amount, max: amount }))
    .min(1)
    .max(12),
});

const list = z.object({
  title: label.optional(),
  format: format.optional(),
  items: z
    .array(
      z.object({
        title: label,
        subtitle: label.optional(),
        date: label.optional(),
        amount: amount.optional(),
        tone: z.enum(["positive", "negative", "neutral"]).optional(),
      }),
    )
    .min(1)
    .max(20),
});

const callout = z.object({
  tone: z.enum(["info", "success", "warning", "danger", "insight"]),
  title: label.optional(),
  text,
});

const headline = z.object({
  kicker: label.optional(),
  text: z.string().trim().min(1).max(120),
  hero: z.boolean().optional(),
});

const card = z.object({
  name: label,
  institution: label.optional(),
  type: z.enum(["credit_card", "bank", "loan", "deposit", "wallet"]).optional(),
  /** Last digits only: the card shows them masked, never a full number. */
  last4: z
    .string()
    .regex(/^\d{2,4}$/)
    .optional(),
  balance: amount,
  balanceLabel: label.optional(),
  limit: amount.optional(),
  due: label.optional(),
});

const board = z.object({
  title: label.optional(),
  rows: z
    .array(
      z.object({
        label: label,
        when: z.string().trim().min(1).max(12),
        amount: amount.optional(),
      }),
    )
    .min(1)
    .max(6),
});

const gauge = z.object({
  label,
  value: amount,
  max: amount.refine((n) => n > 0),
  format: format.optional(),
});

const cards = z.object({
  title: label.optional(),
  items: z
    .array(z.object({ title: label, text, tag: label.optional() }))
    .min(2)
    .max(8),
});

type ChartInput = z.infer<typeof chart>;

export type AssistantBlock =
  | ({ kind: "stats" } & z.infer<typeof stats>)
  | ({ kind: "chart" } & Omit<ChartInput, "data" | "series"> & {
        series: string[];
        data: { label: string; values: Record<string, number> }[];
      })
  | ({ kind: "progress" } & z.infer<typeof progress>)
  | ({ kind: "list" } & z.infer<typeof list>)
  | ({ kind: "callout" } & z.infer<typeof callout>)
  | ({ kind: "headline" } & z.infer<typeof headline>)
  | ({ kind: "card" } & z.infer<typeof card>)
  | ({ kind: "board" } & z.infer<typeof board>)
  | ({ kind: "gauge" } & z.infer<typeof gauge>)
  | ({ kind: "cards" } & z.infer<typeof cards>);

/** Every kind but the chart, which is reshaped after it parses. */
const SCHEMAS = {
  stats,
  progress,
  list,
  callout,
  headline,
  card,
  board,
  gauge,
  cards,
} as const;

/**
 * A chart's rows as the model writes them, `{ "label": "Jan", "Spent": 1200 }`,
 * split into the label and its numbers. Series default to every numeric key
 * of the first row, so a one-series chart needs no `series` at all.
 */
function normaliseChart(input: ChartInput): AssistantBlock | null {
  const series =
    input.series ??
    Object.entries(input.data[0])
      .filter(([key, value]) => key !== "label" && typeof value === "number")
      .map(([key]) => key)
      .slice(0, 5);
  if (series.length === 0) return null;
  const data = input.data.map((row) => ({
    label: String(row.label ?? ""),
    values: Object.fromEntries(
      series.map((name) => {
        const value = Number(row[name]);
        return [name, Number.isFinite(value) ? value : 0];
      }),
    ),
  }));
  return { kind: "chart", ...input, series, data };
}

export function parseAssistantBlock(
  lang: string,
  source: string,
): AssistantBlock | null {
  if (!lang.startsWith("ui-")) return null;
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    return null;
  }
  const kind = lang.slice("ui-".length);
  if (kind === "chart") {
    const r = chart.safeParse(json);
    return r.success ? normaliseChart(r.data) : null;
  }
  if (!Object.hasOwn(SCHEMAS, kind)) return null;
  const r = SCHEMAS[kind as keyof typeof SCHEMAS].safeParse(json);
  return r.success ? ({ kind, ...r.data } as AssistantBlock) : null;
}

/** The system-prompt paragraph that teaches the model these blocks. */
export const ASSISTANT_BLOCKS_PROMPT = [
  'When a picture says it better than prose, add a visual block: a fenced code block whose language is ui-<kind> and whose body is one JSON object. The app draws it; never describe the block in words or repeat its numbers in a table. Use at most three per reply, only with figures you got from the tools, and keep a sentence of plain text around them. Amounts are rupees as plain numbers (1250.5, not "₹1,250.50"). "format" is "inr" (default), "number" or "percent".',
  '- ui-stats: 1-6 headline figures. {"title"?, "items": [{"label", "value", "format"?, "change"?, "changeLabel"?, "changeAsPercent"?}]}',
  '- ui-chart: a trend or breakdown. {"type": "bar"|"hbar"|"line"|"area"|"pie"|"donut", "title"?, "format"?, "stacked"?, "series"?: ["Spent", "Income"], "data": [{"label": "Jan", "Spent": 1200, "Income": 5000}]}. Months over time: line, area or bar. Category split: donut, or hbar when labels are long. pie and donut read only the first series.',
  '- ui-progress: spending against a limit or budget. {"title"?, "format"?, "items": [{"label", "value", "max"}]}',
  '- ui-list: a few notable rows, such as largest transactions or upcoming bills. {"title"?, "format"?, "items": [{"title", "subtitle"?, "date"?, "amount"?, "tone"?: "positive"|"negative"|"neutral"}]}',
  '- ui-callout: one warning or takeaway; "insight" for a finding worth pausing on. {"tone": "info"|"success"|"warning"|"danger"|"insight", "title"?, "text"}',
  '- ui-headline: a one-line summary to open a longer answer, plain text with the one key figure or word wrapped in **…** to highlight it. Set "hero": true only for a period recap such as "your September", at most once in a chat. {"kicker"?, "text", "hero"?}',
  '- ui-card: one account, card or loan when the answer is about that account. last4 is the last 2-4 digits only. {"name", "institution"?, "type"?: "credit_card"|"bank"|"loan"|"deposit"|"wallet", "last4"?, "balance", "balanceLabel"?, "limit"?, "due"?}',
  '- ui-board: what is coming up, such as bills or EMIs due, as a flip board. Keep label short (12 characters). {"title"?, "rows": [{"label", "when": "12 OCT", "amount"?}]}',
  '- ui-gauge: one ratio that is the whole answer, such as how much of a card limit or budget is used. {"label": "of HDFC limit used", "value", "max", "format"?}',
  '- ui-cards: 2-8 separate tips or suggestions the owner can flip through. {"title"?, "items": [{"title", "text", "tag"?}]}',
  'Example:\n```ui-chart\n{"type": "donut", "title": "September spending", "data": [{"label": "Food", "Spent": 8200}, {"label": "Travel", "Spent": 3100}]}\n```',
].join("\n");
