import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import { connectors } from "@/lib/db/schema/connectors";
import {
  financeAccounts,
  financeAttachmentCopies,
  financeAttachments,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newConnectorId,
  newFinanceAccountId,
  newFinanceAttachmentId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { setBillUploadSettings } from "@/lib/settings/store";
import {
  connectorRemovalBlocker,
  countBillsOnlyOn,
  googleDriveConnectorIds,
} from "./in-use";

let ownerId: string;
let transactionId: string;

async function seedConnector(type = "s3", config: object = {}) {
  const id = newConnectorId();
  await db.insert(connectors).values({
    id,
    scope: "global",
    type,
    name: id,
    config: config as never,
  });
  return id;
}

/** A bill with a copy on each of `on`; unsaved when `saved` is false. */
async function seedBill(on: string[], saved = true) {
  const id = newFinanceAttachmentId();
  await db.insert(financeAttachments).values({
    id,
    userId: ownerId,
    transactionId: saved ? transactionId : null,
    fileName: "bill.pdf",
    contentType: "application/pdf",
    sizeBytes: 10,
  });
  for (const connectorId of on) {
    await db
      .insert(financeAttachmentCopies)
      .values({ attachmentId: id, connectorId, objectRef: `${id}.pdf` });
  }
  return id;
}

beforeEach(async () => {
  ownerId = randomUUID();
  await db.insert(user).values({
    id: ownerId,
    name: "Owner",
    email: `${ownerId}@example.com`,
    emailVerified: true,
  });
  const accountId = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id: accountId,
    userId: ownerId,
    type: "savings",
    name: "Main",
    balance: 0,
  });
  transactionId = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id: transactionId,
    userId: ownerId,
    accountId,
    direction: "debit",
    amount: 100,
    occurredAt: new Date(),
    description: "Groceries",
  });
  await setBillUploadSettings(
    { maxFiles: 5, maxFileSizeMb: 10, connectorIds: [] },
    ownerId,
  );
});

describe("countBillsOnlyOn", () => {
  it("counts saved bills with no copy anywhere else", async () => {
    const a = await seedConnector();
    const b = await seedConnector();
    await seedBill([a]);
    await seedBill([a, b]);
    await seedBill([a], false);
    expect(await countBillsOnlyOn([a])).toBe(1);
    expect(await countBillsOnlyOn([b])).toBe(0);
    expect(await countBillsOnlyOn([a, b])).toBe(2);
  });
});

describe("connectorRemovalBlocker", () => {
  it("allows a connector nothing depends on", async () => {
    const a = await seedConnector();
    await seedBill([a], false);
    expect(await connectorRemovalBlocker([a])).toBeNull();
    expect(await connectorRemovalBlocker([])).toBeNull();
  });

  it("refuses a bill upload destination", async () => {
    const a = await seedConnector();
    await setBillUploadSettings(
      { maxFiles: 5, maxFileSizeMb: 10, connectorIds: [a] },
      ownerId,
    );
    expect(await connectorRemovalBlocker([a])).toMatch(/Bill uploads/);
  });

  it("refuses a connector holding a bill's only copy", async () => {
    const a = await seedConnector();
    await seedBill([a]);
    expect(await connectorRemovalBlocker([a])).toMatch(
      /only copy of 1 saved bill/,
    );
  });
});

describe("googleDriveConnectorIds", () => {
  it("finds the Drive connector of one connection only", async () => {
    const mine = await seedConnector("google_drive", { connectionId: "gc_1" });
    await seedConnector("google_drive", { connectionId: "gc_2" });
    await seedConnector("s3", { connectionId: "gc_1" });
    expect(await googleDriveConnectorIds("gc_1")).toEqual([mine]);
  });
});
