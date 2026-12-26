import { getGmailMessage, searchGmail } from "@/lib/google/gmail";
import {
  DISCOVERY_SEARCH,
  type DiscoveryKind,
  type DiscoveryMail,
  SAMPLE_PAGE,
  SAMPLE_ROUNDS,
  senderOf,
} from "./mail-discovery";
import { ruleToGmail } from "./mail-query";

/** Senders one search leaves out, so the query stays a sane length. */
const EXCLUDE_MAX = 30;

const without = (sender: string) =>
  ruleToGmail({
    type: "rule",
    id: "",
    field: "from",
    negate: true,
    value: sender,
  });

/**
 * A few recent emails of one kind, headers only. Each further search leaves
 * out the senders already seen, or one busy bank would fill the sample.
 */
export async function sampleMail(
  accessToken: string,
  kind: DiscoveryKind,
): Promise<DiscoveryMail[]> {
  const found = new Map<string, DiscoveryMail>();
  const seen = new Set<string>();
  for (let round = 0; round < SAMPLE_ROUNDS; round++) {
    const page = await searchGmail(accessToken, {
      query: [
        DISCOVERY_SEARCH[kind],
        ...[...seen].slice(0, EXCLUDE_MAX).map(without),
      ].join(" "),
      maxResults: SAMPLE_PAGE,
    });
    const before = seen.size;
    for (const { id, from, subject, date } of page.messages) {
      found.set(id, { id, from, subject, date });
      const sender = senderOf(from);
      if (sender) seen.add(sender);
    }
    if (!page.nextPageToken || seen.size === before) break;
  }
  return [...found.values()];
}

/**
 * Whether Gmail verified who sent an email; null when it couldn't be asked.
 * Only then does a statement get read or an alert confirm itself. The rest of
 * the message is dropped here.
 */
export async function senderVerified(
  accessToken: string,
  messageId: string,
  sender: string,
): Promise<boolean | null> {
  try {
    const { verifiedFrom } = await getGmailMessage(accessToken, messageId);
    return verifiedFrom === sender;
  } catch {
    return null;
  }
}
