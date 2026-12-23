"use client";

import { LayoutTemplate, Pencil, Save, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatMoney } from "@/lib/finance/model";
import type { SettlementTemplateData } from "@/lib/finance/queries";
import {
  applySettlementTemplate,
  deleteSettlementTemplate,
  renameSettlementTemplate,
  saveSettlementTemplate,
} from "../settlement-template-actions";
import {
  FormDialog,
  SegmentedField,
  SelectField,
  TextField,
} from "./form-dialog";
import { IconButton } from "./icon-button";

const read = (formData: FormData, key: string) =>
  String(formData.get(key) ?? "");

const NEW_TEMPLATE = "new";

/** Saves the cycle on screen as a new template, or over an existing one. */
export function SaveTemplateButton({
  settlementId,
  label,
  templates,
}: {
  settlementId: string;
  /** The cycle's name, for the dialog's wording. */
  label: string;
  templates: SettlementTemplateData[];
}) {
  const id = useId();
  const [target, setTarget] = useState(NEW_TEMPLATE);
  const existing = templates.find((t) => t.id === target);
  return (
    <FormDialog
      icon={Save}
      title="Save as template"
      description={`Keeps ${label}'s bills and budget to reuse. Card bills and bills that vary stay blank, so they start at that month's figures.`}
      submitLabel="Save"
      successMessage="Template saved"
      action={async (formData) => {
        const saved = await saveSettlementTemplate({
          settlementId,
          name: read(formData, "name"),
          id: existing?.id,
        });
        return saved.ok ? { ok: true } : saved;
      }}
      trigger={
        <Button variant="outline" size="sm" className="gap-1.5 text-xs">
          <Save className="size-3.5" />
          Save cycle
        </Button>
      }
    >
      {templates.length > 0 ? (
        <SelectField
          id={`${id}-target`}
          label="Save to"
          value={target}
          onValueChange={setTarget}
        >
          <option value={NEW_TEMPLATE}>A new template</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              Replace {t.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name"
        placeholder="Bonus month…"
        defaultValue={existing?.name ?? ""}
        maxLength={80}
        required
      />
    </FormDialog>
  );
}

/** Adds to the cycle, or swaps its unsettled lines for the template's. */
function ApplyTemplateButton({
  settlementId,
  label,
  template,
}: {
  settlementId: string;
  label: string;
  template: SettlementTemplateData;
}) {
  const [mode, setMode] = useState<"add" | "replace">("add");
  return (
    <FormDialog
      icon={LayoutTemplate}
      title={`Use ${template.name}`}
      description={
        mode === "add"
          ? `Adds what ${label} doesn't have yet. Lines already on it stay as they are.`
          : `Removes every line of ${label} not yet paid, then adds the template's. Paid lines stay.`
      }
      submitLabel={mode === "add" ? "Add lines" : "Replace lines"}
      successMessage="Template applied"
      action={async () => {
        const applied = await applySettlementTemplate({
          settlementId,
          templateId: template.id,
          replace: mode === "replace",
        });
        return applied.ok ? { ok: true } : applied;
      }}
      trigger={
        <Button
          variant="outline"
          size="sm"
          className="text-xs"
          aria-label={`Use ${template.name}`}
        >
          Use
        </Button>
      }
    >
      <SegmentedField
        name="mode"
        label="How"
        value={mode}
        onChange={setMode}
        options={[
          { value: "add", label: "Add missing" },
          { value: "replace", label: "Replace unpaid" },
        ]}
      />
    </FormDialog>
  );
}

function RenameTemplateButton({
  template,
}: {
  template: SettlementTemplateData;
}) {
  const id = useId();
  return (
    <FormDialog
      icon={Pencil}
      title={`Rename ${template.name}`}
      submitLabel="Save"
      successMessage="Template renamed"
      action={(formData) =>
        renameSettlementTemplate(template.id, read(formData, "name"))
      }
      trigger={
        <IconButton label={`Rename ${template.name}`}>
          <Pencil />
        </IconButton>
      }
    >
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name"
        defaultValue={template.name}
        maxLength={80}
        required
      />
    </FormDialog>
  );
}

function summary(template: SettlementTemplateData): string {
  const bills = template.items.filter((i) => i.section === "bills");
  const budget = template.items.filter((i) => i.section === "budget");
  const total = bills
    .filter((i) => i.countInTotal)
    .reduce((sum, i) => sum + (i.amount ?? 0), 0);
  const planned = budget.reduce((sum, i) => sum + (i.amount ?? 0), 0);
  return [
    `${bills.length} ${bills.length === 1 ? "bill" : "bills"}, ${formatMoney(total)}`,
    `${budget.length} budget ${budget.length === 1 ? "line" : "lines"}, ${formatMoney(planned)}`,
  ].join(" · ");
}

/** The owner's templates; "Use" shows on a cycle that has been started. */
export function TemplatesList({
  templates,
  settlementId,
  label,
}: {
  templates: SettlementTemplateData[];
  settlementId: string | null;
  label: string;
}) {
  if (templates.length === 0) {
    return (
      <p className="text-pretty px-4 py-8 text-center text-sm text-muted-foreground">
        None yet. Save a planned cycle here to start another month from it.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border">
      {templates.map((template) => (
        <li
          key={template.id}
          className="flex items-center gap-2 px-3 py-2 sm:gap-3 sm:px-5"
        >
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{template.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {summary(template)}
            </p>
          </div>
          {settlementId ? (
            <ApplyTemplateButton
              settlementId={settlementId}
              label={label}
              template={template}
            />
          ) : null}
          <RenameTemplateButton template={template} />
          <ConfirmDialog
            tone="destructive"
            title={`Delete ${template.name}?`}
            description="Cycles already started from it keep their lines."
            confirmLabel="Delete"
            successMessage="Template deleted"
            action={() => deleteSettlementTemplate(template.id)}
            trigger={
              <IconButton label={`Delete ${template.name}`} destructive>
                <Trash2 />
              </IconButton>
            }
          />
        </li>
      ))}
    </ul>
  );
}
