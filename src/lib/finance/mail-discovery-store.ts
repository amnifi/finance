import { decryptString, encryptString } from "@/lib/crypto/secretbox";
import {
  type DiscoveryKind,
  type Prefill,
  type RulePrefill,
  type RuleSenders,
  readPrefill,
} from "./mail-discovery";
import { listMailQueries } from "./mail-queries";
import { parseMailGroup, ruleSenders } from "./mail-query";
import { listStatementSources } from "./statement-queries";

const KEY_ENV_VAR = "GOOGLE_TOKEN_ENCRYPTION_KEY";
const PURPOSE = "mail-rule-prefill";
const TOKEN_MAX = 2000;

/**
 * A suggestion as one opaque URL value. Sealed because URLs reach logs and
 * the install's analytics, which shouldn't learn where someone banks, and so
 * that nobody else can write a link that fills in a rule.
 */
export function sealPrefill(ownerId: string, prefill: Prefill): string {
  return encryptString(
    JSON.stringify({ ...prefill, purpose: PURPOSE, ownerId }),
    KEY_ENV_VAR,
  )
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** The owner's own sealed suggestion; null for anything else. */
export function openPrefill(
  ownerId: string,
  kind: DiscoveryKind,
  token: unknown,
): RulePrefill | null {
  if (typeof token !== "string" || token.length > TOKEN_MAX) return null;
  try {
    const sealed = JSON.parse(decryptString(token, KEY_ENV_VAR));
    return sealed?.purpose === PURPOSE && sealed.ownerId === ownerId
      ? readPrefill(sealed, kind)
      : null;
  } catch {
    return null;
  }
}

export async function loadRuleSenders(ownerId: string): Promise<RuleSenders> {
  const [alerts, statements] = await Promise.all([
    listMailQueries(ownerId),
    listStatementSources(ownerId),
  ]);
  const named = (rule: { name: string; conditions: unknown }) => {
    const group = parseMailGroup(rule.conditions);
    return { name: rule.name, senders: group ? ruleSenders(group) : [] };
  };
  return { alerts: alerts.map(named), statements: statements.map(named) };
}
