"use client";

import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PendingSpend } from "@/lib/family/spend-service";
import {
  FormDialog,
  SelectField,
  TextField,
} from "../../_components/form-dialog";
import { editFamilySpend, submitFamilySpend } from "../actions";

export type SpendableAccount = {
  id: string;
  name: string;
  ownerName: string;
};

const todayKey = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(),
  );

/**
 * Records spending on an account another member lets the person use. It is
 * not recorded yet: the owner approves it first, and says so right where it
 * is entered.
 */
export function AddFamilySpend({ accounts }: { accounts: SpendableAccount[] }) {
  return (
    <FormDialog
      icon={Plus}
      title="Add family spend"
      description="You're spending from someone else's account, so they approve it before it counts. Until then it stays out of the family totals and their balance."
      submitLabel="Send for approval"
      successMessage="Sent for approval"
      action={submitFamilySpend}
      submitDisabled={accounts.length === 0}
      trigger={
        <Button size="sm" className="min-h-11 gap-1.5 text-xs sm:min-h-8">
          <Plus />
          Add family spend
        </Button>
      }
    >
      <SelectField
        label="Account"
        name="accountId"
        placeholder="Choose an account"
        required
        options={accounts.map((a) => ({
          value: a.id,
          label: a.name,
          description: `${a.ownerName}'s account`,
        }))}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Amount (₹)"
          name="amount"
          inputMode="decimal"
          required
          placeholder="0.00"
        />
        <TextField
          label="Date"
          name="date"
          type="date"
          required
          defaultValue={todayKey()}
        />
      </div>
      <TextField
        label="What was it for"
        name="description"
        required
        maxLength={80}
        placeholder="Milk and bread"
      />
    </FormDialog>
  );
}

/** Corrects one of the person's own pending submissions. */
export function EditFamilySpend({ spend }: { spend: PendingSpend }) {
  return (
    <FormDialog
      icon={Pencil}
      title="Edit family spend"
      description={`Still waiting for ${spend.owner.name} to approve it.`}
      submitLabel="Save"
      successMessage="Saved"
      action={(formData) => editFamilySpend(spend.id, formData)}
      trigger={
        <Button
          size="sm"
          variant="outline"
          className="min-h-11 gap-1.5 text-xs sm:min-h-8"
        >
          <Pencil />
          Edit
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Amount (₹)"
          name="amount"
          inputMode="decimal"
          required
          defaultValue={spend.amount.toFixed(2)}
        />
        <TextField
          label="Date"
          name="date"
          type="date"
          required
          defaultValue={spend.date}
        />
      </div>
      <TextField
        label="What was it for"
        name="description"
        required
        maxLength={80}
        defaultValue={spend.description}
      />
    </FormDialog>
  );
}
