import { ArrowRight, CircleCheck } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { IconTile } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

export type DoneSummary = {
  familyName: string;
  people: number;
  invited: number;
  /** Null without the Finance app. */
  finance: {
    defaultLabel: string;
    sharedAccounts: number;
    sharingEnabled: boolean;
  } | null;
};

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Step 5: what is set, and where to go next. */
export function DoneStep({ summary }: { summary: DoneSummary }) {
  const lines = [
    `Family “${summary.familyName}” with ${plural(summary.people, "person", "people")}${
      summary.invited > 0 ? `, ${summary.invited} invited` : ""
    }.`,
    ...(summary.finance
      ? [
          summary.finance.sharingEnabled
            ? "Family sharing is on."
            : "Family sharing is off. These choices apply once you turn it on, from the Family page.",
          `New spending: ${summary.finance.defaultLabel}.`,
          summary.finance.sharedAccounts > 0
            ? `${plural(summary.finance.sharedAccounts, "account", "accounts")} shared with family members.`
            : "No accounts shared yet. Everything stays private until you share it.",
        ]
      : []),
  ];
  const link = "h-11 w-full justify-between gap-2 sm:h-9 sm:w-fit";
  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={CircleCheck} tone="emerald" />
        <div className="min-w-0 space-y-1">
          <CardTitle>You’re all set</CardTitle>
          <CardDescription className="text-pretty">
            Here’s what you set up.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <ul className="space-y-1.5 text-sm text-pretty text-foreground">
          {lines.map((line) => (
            <li key={line} className="flex gap-2">
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
              <span className="min-w-0">{line}</span>
            </li>
          ))}
        </ul>
        {summary.finance ? (
          <p className="text-xs text-pretty text-muted-foreground">
            To share a transaction, confirm it and choose Family. You can change
            it later, and anything you leave as Personal stays private.
          </p>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Link
            href={"/app/organization" as Route}
            className={cn(buttonVariants({ variant: "accent" }), link)}
          >
            Go to Family
            <ArrowRight className="size-4" />
          </Link>
          {summary.finance ? (
            <>
              <Link
                href={"/app/finance" as Route}
                className={cn(buttonVariants({ variant: "outline" }), link)}
              >
                Open Finance
                <ArrowRight className="size-4" />
              </Link>
              <Link
                href={"/app/finance/family" as Route}
                className={cn(buttonVariants({ variant: "outline" }), link)}
              >
                Family book
                <ArrowRight className="size-4" />
              </Link>
            </>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
