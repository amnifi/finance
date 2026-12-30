import { z } from "zod";

export const panelLabels = {
  Insights: "Cash flow",
  Spending: "Spending by category",
  Transactions: "Transactions",
  Settlement: "Monthly settlement",
  Expense: "New expense",
  Cards: "Credit cards",
  Family: "Personal and family spending",
  Automation: "Mail rules",
};

export const panel = z.enum(
  Object.keys(panelLabels) as [
    keyof typeof panelLabels,
    ...(keyof typeof panelLabels)[],
  ],
);
export const dashboardMonth = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);
const id = z.string().trim().min(1).max(64);
export const layoutSchema = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\n\r`]+$/),
  panels: z
    .array(panel)
    .min(1)
    .max(panel.options.length)
    .refine(
      (items) => new Set(items).size === items.length,
      "Choose each panel once.",
    ),
  month: dashboardMonth.optional(),
});
export const dashboardSchema = layoutSchema.extend({
  query: z.string().max(100).optional(),
  accountId: id.optional(),
  categoryId: id.optional(),
  expense: z
    .strictObject({
      amount: z.number().positive().optional(),
      description: z.string().max(80).optional(),
      occurredAt: z.iso
        .datetime({ local: true, precision: -1 })
        .refine((value) => value.length === 16)
        .optional(),
      scope: z.enum(["personal", "family"]).optional(),
    })
    .optional(),
  rule: z
    .strictObject({
      name: z.string().max(60).optional(),
      from: z.string().max(300).optional(),
      subject: z.string().max(300).optional(),
    })
    .optional(),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
export type Panel = z.infer<typeof panel>;

// Only enum members enter OpenUI Lang. Free text and record IDs remain React data.
export function dashboardProgram(layout: Dashboard) {
  return `root = Dashboard([${layout.panels.map((name) => `${name}()`).join(", ")}])`;
}
export function parseDashboard(source: string) {
  try {
    return dashboardSchema.safeParse(JSON.parse(source)).data ?? null;
  } catch {
    return null;
  }
}
export const dashboardPrompt = `For interactive reports or editable drafts use one fenced ui-dashboard JSON block, e.g.
\`\`\`ui-dashboard
{"title":"Monthly review","panels":["Insights","Spending","Transactions"]}
\`\`\`
Choose one or more distinct panels in order: ${panel.options.join(", ")}. Omit month for the current month or set YYYY-MM for Spending, Transactions, Family and Settlement. Insights uses the current cycle, Cards uses current bills. Family compares the owner's confirmed expenses by scope. For Transactions optionally set query, accountId, categoryId. For Expense optionally set accountId, categoryId and expense:{amount,description,occurredAt,scope} (rupees, local YYYY-MM-DDTHH:mm, personal or family). For Automation set rule:{name,from,subject} for a new disabled mail rule. Use real IDs from list_accounts and list_categories. Panels load live data. Use tools for any figures you mention. Drafts do not perform writes. Never submit the same change alongside its form.`;
export const savedDashboardInstructions =
  "Use save_dashboard only on request to save a reusable Finance layout as a new chat. list_dashboards returns saved layouts. Omit month for a rolling calendar month. Layouts exclude drafts and financial results.";

export type DashboardChange = {
  name:
    | "save_transaction"
    | "pay_settlement_item"
    | "pay_settlement_items"
    | "save_mail_query"
    | "save_dashboard";
  input: Record<string, unknown>;
};
