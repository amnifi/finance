"use client";

import { FolderPlus, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  countRules,
  MAX_GROUP_DEPTH,
  MAX_RULES,
  type MailCombinator,
  type MailField,
  type MailGroup,
  type MailNode,
  type MailRule,
  mailField,
  newGroup,
  newRule,
  RELATIVE_UNITS,
  SIZE_UNITS,
} from "@/lib/finance/mail-query";
import { cn } from "@/lib/utils";

/** Field picker sections, in the order Gmail's filter dialog lists them. */
const FIELD_SECTIONS: { label: string; fields: MailField[] }[] = [
  {
    label: "People",
    fields: ["from", "to", "cc", "bcc", "deliveredto", "list"],
  },
  {
    label: "Content",
    fields: ["subject", "words", "phrase", "filename"],
  },
  { label: "Where", fields: ["in", "label", "category", "is", "has"] },
  {
    label: "When",
    fields: ["after", "before", "newer_than", "older_than"],
  },
  { label: "Size", fields: ["larger", "smaller"] },
  { label: "Advanced", fields: ["rfc822msgid", "raw"] },
];

/** Friendlier names than the library's for the technical fields. */
const FIELD_LABELS: Partial<Record<MailField, string>> = {
  rfc822msgid: "Message ID",
  raw: "Gmail search syntax",
};

function fieldLabel(id: MailField): string {
  return FIELD_LABELS[id] ?? mailField(id).label;
}

/** 1-based position of every condition, in reading order, across groups. */
function numberRules(group: MailGroup, out = new Map<string, number>()) {
  for (const child of group.children) {
    if (child.type === "rule") out.set(child.id, out.size + 1);
    else numberRules(child, out);
  }
  return out;
}

/** Enter in a condition's input runs the search (not mid-IME, not Shift). */
function submitOnEnter(onSubmit?: () => void) {
  return (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      onSubmit
    ) {
      event.preventDefault();
      onSubmit();
    }
  };
}

function mapGroup(
  group: MailGroup,
  id: string,
  update: (node: MailNode) => MailNode | null,
): MailGroup {
  const children: MailNode[] = [];
  for (const child of group.children) {
    if (child.id === id) {
      const next = update(child);
      if (next) children.push(next);
    } else if (child.type === "group") {
      children.push(mapGroup(child, id, update));
    } else {
      children.push(child);
    }
  }
  return { ...group, children };
}

/**
 * Edits a query tree: conditions joined by AND or OR, with nested groups for
 * mixing the two — `(from:a OR from:b) has:attachment` is an AND group
 * holding an OR group and a condition.
 */
export function MailQueryBuilder({
  value,
  onChange,
  onSubmit,
}: {
  value: MailGroup;
  onChange: (next: MailGroup) => void;
  /** Called when Enter is pressed in a condition's text or number input. */
  onSubmit?: () => void;
}) {
  const numbers = numberRules(value);
  const full = countRules(value) >= MAX_RULES;

  function update(id: string, fn: (node: MailNode) => MailNode | null) {
    onChange(
      id === value.id ? (fn(value) as MailGroup) : mapGroup(value, id, fn),
    );
  }

  return (
    <GroupEditor
      group={value}
      depth={0}
      full={full}
      numbers={numbers}
      onSubmit={onSubmit}
      update={update}
    />
  );
}

function GroupEditor({
  group,
  depth,
  full,
  numbers,
  onSubmit,
  update,
}: {
  group: MailGroup;
  depth: number;
  full: boolean;
  numbers: Map<string, number>;
  onSubmit?: () => void;
  update: (id: string, fn: (node: MailNode) => MailNode | null) => void;
}) {
  const nested = depth > 0;

  function add(node: MailNode) {
    update(group.id, (g) =>
      g.type === "group" ? { ...g, children: [...g.children, node] } : g,
    );
  }

  return (
    <div
      className={cn(
        "space-y-3",
        nested && "rounded-xl border border-dashed border-border p-2 sm:p-3",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {nested ? "Group: match" : "Match"}
        </span>
        <CombinatorToggle
          value={group.combinator}
          onChange={(combinator) =>
            update(group.id, (g) =>
              g.type === "group" ? { ...g, combinator } : g,
            )
          }
        />
        <span className="text-xs text-muted-foreground">of these</span>
        {nested ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto pointer-coarse:size-11"
            aria-label="Remove group"
            onClick={() => update(group.id, () => null)}
          >
            <Trash2 />
          </Button>
        ) : null}
      </div>

      {group.children.length === 0 ? (
        <p className="text-xs text-muted-foreground text-pretty">
          No conditions — this group matches every message.
        </p>
      ) : null}

      <ul className="space-y-3">
        {group.children.map((child, index) => (
          <li key={child.id} className="space-y-3">
            {index > 0 ? (
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                {group.combinator === "and" ? "and" : "or"}
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
              </div>
            ) : null}
            {child.type === "rule" ? (
              <RuleEditor
                rule={child}
                n={numbers.get(child.id) ?? index + 1}
                onSubmit={onSubmit}
                onChange={(rule) => update(child.id, () => rule)}
                onRemove={() => update(child.id, () => null)}
              />
            ) : (
              <GroupEditor
                group={child}
                depth={depth + 1}
                full={full}
                numbers={numbers}
                onSubmit={onSubmit}
                update={update}
              />
            )}
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={full}
          className="pointer-coarse:min-h-11"
          onClick={() => add(newRule())}
        >
          <Plus />
          Condition
        </Button>
        {depth < MAX_GROUP_DEPTH - 1 ? (
          <Button
            variant="outline"
            size="sm"
            disabled={full}
            className="pointer-coarse:min-h-11"
            onClick={() =>
              add(newGroup(group.combinator === "and" ? "or" : "and"))
            }
          >
            <FolderPlus />
            Group
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function CombinatorToggle({
  value,
  onChange,
}: {
  value: MailCombinator;
  onChange: (value: MailCombinator) => void;
}) {
  return (
    <fieldset className="m-0 inline-flex min-w-0 rounded-lg border border-border bg-card p-0.5">
      <legend className="sr-only">Match conditions</legend>
      {(
        [
          ["and", "All"],
          ["or", "Any"],
        ] as const
      ).map(([option, label]) => (
        <button
          key={option}
          type="button"
          aria-pressed={value === option}
          onClick={() => onChange(option)}
          className={cn(
            "min-h-8 rounded-md px-2.5 text-xs font-semibold transition-colors pointer-coarse:min-h-11",
            value === option
              ? "bg-accent text-accent-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </fieldset>
  );
}

function RuleEditor({
  rule,
  n,
  onChange,
  onRemove,
  onSubmit,
}: {
  rule: MailRule;
  n: number;
  onChange: (rule: MailRule) => void;
  onRemove: () => void;
  onSubmit?: () => void;
}) {
  const field = mailField(rule.field);

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border p-2 sm:grid sm:grid-cols-[minmax(0,12rem)_auto_minmax(0,1fr)_auto]">
      <NativeSelect
        aria-label={`Condition ${n} field`}
        className="w-full min-w-0 flex-1 pointer-coarse:h-11 sm:flex-none"
        value={rule.field}
        onChange={(event) => {
          // A new field resets the value: an address does not carry over
          // into a date, and a choice field starts on its first option.
          const next = newRule(event.target.value as MailField);
          onChange({ ...next, id: rule.id, negate: rule.negate });
        }}
      >
        {FIELD_SECTIONS.map((section) => (
          <NativeSelectOptGroup key={section.label} label={section.label}>
            {section.fields.map((id) => (
              <NativeSelectOption key={id} value={id}>
                {fieldLabel(id)}
              </NativeSelectOption>
            ))}
          </NativeSelectOptGroup>
        ))}
      </NativeSelect>

      <OperatorToggle
        label={`Condition ${n} operator`}
        negate={rule.negate}
        positive={field.kind === "choice" ? "is" : "matches"}
        negative={field.kind === "choice" ? "is not" : "doesn’t match"}
        onChange={(negate) => onChange({ ...rule, negate })}
      />

      <div className="order-last min-w-0 basis-full sm:order-none sm:basis-auto">
        <RuleValue rule={rule} n={n} onChange={onChange} onSubmit={onSubmit} />
      </div>

      <Button
        variant="ghost"
        size="icon"
        aria-label={`Remove condition ${n}`}
        className="shrink-0 pointer-coarse:size-11"
        onClick={onRemove}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

/** Compact two-option operator: "is" / "is not" (or "matches" / "doesn't match"). */
function OperatorToggle({
  label,
  negate,
  positive,
  negative,
  onChange,
}: {
  label: string;
  negate: boolean;
  positive: string;
  negative: string;
  onChange: (negate: boolean) => void;
}) {
  return (
    <fieldset className="m-0 inline-flex min-w-0 shrink-0 rounded-lg border border-border bg-card p-0.5">
      <legend className="sr-only">{label}</legend>
      {(
        [
          [false, positive],
          [true, negative],
        ] as const
      ).map(([option, text]) => (
        <button
          key={text}
          type="button"
          aria-pressed={negate === option}
          onClick={() => onChange(option)}
          className={cn(
            "min-h-8 whitespace-nowrap rounded-md px-2 text-xs font-semibold transition-colors pointer-coarse:min-h-11",
            negate === option
              ? "bg-accent text-accent-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}

function RuleValue({
  rule,
  n,
  onChange,
  onSubmit,
}: {
  rule: MailRule;
  n: number;
  onChange: (rule: MailRule) => void;
  onSubmit?: () => void;
}) {
  const field = mailField(rule.field);
  const label = `Condition ${n} ${fieldLabel(rule.field).toLowerCase()}`;

  switch (field.kind) {
    case "choice":
      return (
        <NativeSelect
          aria-label={label}
          className="w-full"
          value={rule.value}
          onChange={(event) => onChange({ ...rule, value: event.target.value })}
        >
          {field.choices?.map((choice) => (
            <NativeSelectOption key={choice.value} value={choice.value}>
              {choice.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      );
    case "date":
      return (
        <Input
          type="date"
          name="condition-date"
          aria-label={label}
          className="pointer-coarse:h-11"
          value={rule.value}
          onChange={(event) => onChange({ ...rule, value: event.target.value })}
        />
      );
    case "relative":
    case "size": {
      const units = field.kind === "relative" ? RELATIVE_UNITS : SIZE_UNITS;
      return (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,7rem)] gap-2">
          <Input
            type="number"
            name="condition-number"
            inputMode="numeric"
            min={0}
            aria-label={label}
            placeholder="0"
            className="pointer-coarse:h-11"
            onKeyDown={submitOnEnter(onSubmit)}
            value={rule.value}
            onChange={(event) =>
              onChange({ ...rule, value: event.target.value })
            }
          />
          <NativeSelect
            aria-label={`Condition ${n} unit`}
            className="w-full pointer-coarse:h-11"
            value={rule.unit}
            onChange={(event) =>
              onChange({ ...rule, unit: event.target.value })
            }
          >
            {units.map((unit) => (
              <NativeSelectOption key={unit.value} value={unit.value}>
                {unit.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      );
    }
    default:
      return (
        <Input
          type="text"
          name="condition-value"
          aria-label={label}
          placeholder={field.hint}
          autoComplete="off"
          className="pointer-coarse:h-11"
          onKeyDown={submitOnEnter(onSubmit)}
          spellCheck={false}
          value={rule.value}
          onChange={(event) => onChange({ ...rule, value: event.target.value })}
        />
      );
  }
}
