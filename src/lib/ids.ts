import { randomBytes } from "node:crypto";

/**
 * Crockford base32 without the ambiguous characters I, L, O and U.
 * Safe to read aloud and to retype from a dashboard.
 */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Rejection sampling, so every character is uniformly distributed. */
export function randomBase32(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length)) {
      if (byte >= 248) continue; // 248 = 256 - (256 % 32): discard the bias.
      out += ALPHABET[byte % 32];
      if (out.length === length) break;
    }
  }
  return out;
}

/**
 * Time-ordered, prefixed identifier: `<prefix>_<48-bit ms><random>`.
 * Sorting by id therefore roughly sorts by creation time, which keeps
 * pagination and debugging sane without a separate ULID dependency.
 */
export function prefixedId(prefix: string, randomLength = 16): string {
  let time = Date.now();
  let timePart = "";
  for (let i = 0; i < 10; i++) {
    timePart = ALPHABET[time % 32] + timePart;
    time = Math.floor(time / 32);
  }
  return `${prefix}_${timePart}${randomBase32(randomLength)}`;
}

export const newAuditLogId = () => prefixedId("aud");
// `cnr`, not `dst`: rows created before the rename keep their `dst_` ids.
// Nothing parses the prefix — it is a readability aid in logs and audit
// entries — so the two coexist rather than being rewritten, which would
// break every `backup_copies.connector_id` and audit `targetId` pointing at
// them.
export const newConnectorId = () => prefixedId("cnr");
export const newGoogleConnectionId = () => prefixedId("gcn");
export const newNotificationChannelId = () => prefixedId("nch");
export const newNotificationRuleId = () => prefixedId("nrl");
export const newFinanceInstitutionId = () => prefixedId("fin");
export const newFinanceAccountId = () => prefixedId("fac");
export const newFinanceInstrumentId = () => prefixedId("fis");
export const newFinanceLimitGroupId = () => prefixedId("flg");
export const newFinanceCategoryId = () => prefixedId("fct");
export const newFinanceTransactionId = () => prefixedId("ftx");
export const newFinanceEmailImportId = () => prefixedId("fem");
export const newFinanceMailboxId = () => prefixedId("fmb");
export const newFinanceMailQueryId = () => prefixedId("fmq");
export const newFinanceMailSyncRunId = () => prefixedId("fms");
export const newFinanceAttachmentId = () => prefixedId("fat");
export const newFinanceRecurringBillId = () => prefixedId("frb");
export const newFinanceSettlementId = () => prefixedId("fst");
export const newFinanceSettlementItemId = () => prefixedId("fsi");
export const newFinanceSettlementTemplateId = () => prefixedId("fsp");
export const newFinanceSettlementTemplateItemId = () => prefixedId("fsl");
export const newFinanceCategoryRuleId = () => prefixedId("fcr");
export const newFinanceSubscriptionId = () => prefixedId("fsb");
export const newFinanceEmbeddingId = () => prefixedId("fev");
export const newFinanceAssistantChatId = () => prefixedId("fch");
export const newFinanceSecretId = () => prefixedId("fsc");
export const newFinanceStatementSourceId = () => prefixedId("fss");
export const newFinanceStatementId = () => prefixedId("fsm");
export const newFinanceStatementLineId = () => prefixedId("fsn");
export const newFinanceCheckAdjustmentId = () => prefixedId("fca");
