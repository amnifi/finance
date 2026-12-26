import { automationPage, pageAutomation, tool } from "./assistant-tool-kit";
import type { FinanceTool } from "./assistant-tools";
import { getStatementCoverage } from "./statement-coverage-data";

const coverage = tool({
  name: "get_statement_coverage",
  title: "Check statement coverage",
  description:
    "Estimate whether monthly bank or card statements appear to be arriving for the owner's eligible accounts. Reports paused and unmapped sources, accounts without an enabled source, accounts with insufficient receipt history, and estimated next periods, gaps or overdue cycles when checked statement periods show a repeat monthly pattern. This is an estimate based on mail received and checked periods; it cannot prove that a bank issued a statement or that all mail was connected. Use the statements settings link to review historical mail and source rules. While more, pass nextOffset as offset.",
  input: automationPage,
  write: false,
  run: async (input, { ownerId }) => {
    const items = await getStatementCoverage(ownerId);
    return pageAutomation(input, items.length, (start, end) => ({
      estimated: true,
      caveat:
        "Coverage uses statements received and checked in this app. Estimates cannot prove that a bank issued a statement or every mailbox was connected.",
      reviewUrl: "/app/finance/automation/settings/statements",
      total: items.length,
      items: items.slice(start, end),
    }));
  },
});

export const COVERAGE_TOOLS: FinanceTool[] = [coverage];
