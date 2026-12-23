"use client";

import { ChevronDown } from "lucide-react";
import { useOptimistic, useTransition } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { FinanceCategory } from "@/lib/db/schema/finance";
import { isEssential } from "@/lib/finance/budget";
import { cn } from "@/lib/utils";
import { setCategoryEssential } from "../insight-actions";

export type Essential = "need" | "want" | "";

const ESSENTIAL_TONE: Record<Exclude<Essential, "">, string> = {
  need: "border-info/25 bg-info/10 text-info",
  want: "border-warning/25 bg-warning/10 text-warning",
};

/**
 * A category's need/want setting, shown at once and saved behind it. `inherited`
 * is what "Auto" resolves to: the category above, or a want at the top level.
 */
export function useEssential(
  node: FinanceCategory,
  categories: FinanceCategory[],
) {
  const [, startTransition] = useTransition();
  const saved: Essential =
    node.essential === null ? "" : node.essential ? "need" : "want";
  const [value, setValue] = useOptimistic(saved);
  const inherited: "need" | "want" = node.parentId
    ? isEssential(categories, node.parentId)
      ? "need"
      : "want"
    : "want";

  const options: { value: Essential; label: string; title: string }[] = [
    { value: "need", label: "Need", title: "Counts as a need" },
    { value: "want", label: "Want", title: "Counts as a want" },
    {
      value: "",
      label: "Auto",
      title: node.parentId
        ? `Same as the category above: ${inherited}`
        : "Unset, counts as a want",
    },
  ];

  const set = (next: Essential) => {
    if (next === value) return;
    startTransition(async () => {
      setValue(next);
      const result = await setCategoryEssential(
        node.id,
        next === "" ? null : next === "need",
      );
      if (!result.ok) toast.add({ type: "error", title: result.error });
    });
  };

  return {
    value,
    set,
    inherited,
    options,
    /** What the row counts as, whichever option is picked. */
    effective: value === "" ? inherited : value,
  };
}

/**
 * Need, Want or Auto as a compact select pill on a row. Auto follows the
 * category above; a top-level category left on Auto counts as a want. The
 * pill is small, its tap target is not: the trigger keeps 44px on touch.
 */
export function EssentialSelect({
  node,
  categories,
}: {
  node: FinanceCategory;
  categories: FinanceCategory[];
}) {
  const { value, set, options, inherited } = useEssential(node, categories);
  const current = options.find((option) => option.value === value);
  return (
    <Select
      value={value || "auto"}
      onValueChange={(next) => set(next === "auto" ? "" : (next as Essential))}
    >
      <SelectTrigger
        aria-label={`${node.name}: counts as`}
        title={current?.title}
        className={cn(
          "min-w-0 gap-1 rounded-xl px-2.5 text-[13px] font-semibold pointer-coarse:h-11",
          value === "" ? "text-muted-foreground" : ESSENTIAL_TONE[value],
        )}
      >
        <span>{current?.label ?? "Auto"}</span>
        <ChevronDown aria-hidden="true" className="opacity-70" />
      </SelectTrigger>
      <SelectContent
        alignItemWithTrigger={false}
        align="end"
        className="w-auto min-w-40"
      >
        {options.map((option) => (
          <SelectItem
            key={option.label}
            value={option.value || "auto"}
            className="text-sm pointer-coarse:min-h-11"
          >
            {option.value === ""
              ? `Auto · follows ${node.parentId ? "parent" : "default"}, ${inherited}`
              : option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
