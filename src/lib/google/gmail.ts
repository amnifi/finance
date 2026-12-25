/**
 * Gmail API reads, with plain `fetch` like the rest of `lib/google`. Only
 * `gmail.readonly` is ever granted, so nothing here can change a mailbox:
 * `watchGmail` changes only where Gmail sends news of it.
 */

import { verifiedSender } from "./verified-sender";

const GMAIL_ENDPOINT = "https://gmail.googleapis.com/gmail/v1/users/me";

export class GmailApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "GmailApiError";
  }
}

async function gmailGet<T>(
  accessToken: string,
  path: string,
  params: URLSearchParams,
): Promise<T> {
  const response = await fetch(`${GMAIL_ENDPOINT}${path}?${params}`, {
    headers: { authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new GmailApiError(
      data.error?.message ?? `Gmail request failed (${response.status})`,
      response.status,
    );
  }
  return data;
}

async function gmailPost<T>(
  accessToken: string,
  path: string,
  body: unknown,
): Promise<T> {
  const response = await fetch(`${GMAIL_ENDPOINT}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new GmailApiError(
      data.error?.message ?? `Gmail request failed (${response.status})`,
      response.status,
    );
  }
  return data;
}

type GmailHeader = { name: string; value: string };

type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailPart[];
};

type GmailMessageResource = {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  sizeEstimate?: number;
  payload?: GmailPart;
};

export type GmailMessageSummary = {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  /** ISO timestamp, from Gmail's `internalDate`. */
  date: string;
  snippet: string;
  unread: boolean;
  hasAttachment: boolean;
  labelIds: string[];
  /** The RFC 822 `Message-ID`, the same in every mailbox the email reached. */
  messageIdHeader: string | null;
};

export type GmailAttachmentInfo = {
  filename: string;
  mimeType: string;
  size: number;
  /** Where the file sits in the message; the same on every fetch. */
  partId: string;
  /** For `getGmailAttachment`. Gmail changes it between fetches, so don't store it. */
  attachmentId: string;
};

export type GmailMessageDetail = GmailMessageSummary & {
  cc: string;
  /** The From address, only when Gmail verified it (`verified-sender.ts`). */
  verifiedFrom: string | null;
  text: string | null;
  html: string | null;
  attachments: GmailAttachmentInfo[];
};

export type GmailSearchPage = {
  messages: GmailMessageSummary[];
  nextPageToken: string | null;
  /** Gmail's own estimate; it is rough for large result sets. */
  resultSizeEstimate: number;
};

const SUMMARY_HEADERS = ["From", "To", "Subject", "Date", "Message-ID"];

function header(part: GmailPart | undefined, name: string): string {
  const lower = name.toLowerCase();
  return (
    part?.headers?.find((h) => h.name.toLowerCase() === lower)?.value ?? ""
  );
}

/** Gmail's snippet arrives HTML-escaped. */
function unescapeSnippet(snippet: string): string {
  return snippet
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function walk(part: GmailPart | undefined, visit: (p: GmailPart) => void) {
  if (!part) return;
  visit(part);
  for (const child of part.parts ?? []) walk(child, visit);
}

function summarize(message: GmailMessageResource): GmailMessageSummary {
  let hasAttachment = false;
  walk(message.payload, (part) => {
    if (part.filename && part.body?.attachmentId) hasAttachment = true;
  });
  return {
    id: message.id,
    threadId: message.threadId,
    from: header(message.payload, "From"),
    to: header(message.payload, "To"),
    subject: header(message.payload, "Subject"),
    date: new Date(Number(message.internalDate ?? 0)).toISOString(),
    snippet: unescapeSnippet(message.snippet ?? ""),
    unread: message.labelIds?.includes("UNREAD") ?? false,
    hasAttachment,
    labelIds: message.labelIds ?? [],
    messageIdHeader: header(message.payload, "Message-ID") || null,
  };
}

function decodeBody(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

/**
 * One page of messages matching `query` — Gmail search syntax, exactly as
 * typed in the search box. The list call returns ids only, so each message's
 * headers are fetched alongside; `metadata` format skips the body.
 */
export async function searchGmail(
  accessToken: string,
  input: { query: string; pageToken?: string | null; maxResults?: number },
): Promise<GmailSearchPage> {
  const params = new URLSearchParams({
    maxResults: String(input.maxResults ?? 25),
  });
  if (input.query) params.set("q", input.query);
  if (input.pageToken) params.set("pageToken", input.pageToken);

  const list = await gmailGet<{
    messages?: { id: string; threadId: string }[];
    nextPageToken?: string;
    resultSizeEstimate?: number;
  }>(accessToken, "/messages", params);

  const metadata = new URLSearchParams({ format: "metadata" });
  for (const name of SUMMARY_HEADERS) metadata.append("metadataHeaders", name);

  const messages = await Promise.all(
    (list.messages ?? []).map((ref) =>
      gmailGet<GmailMessageResource>(
        accessToken,
        `/messages/${encodeURIComponent(ref.id)}`,
        metadata,
      ),
    ),
  );

  return {
    messages: messages.map(summarize),
    nextPageToken: list.nextPageToken ?? null,
    resultSizeEstimate: list.resultSizeEstimate ?? 0,
  };
}

/**
 * Ids only, for walking a large result set without fetching every header —
 * the importer decides what it has not seen before fetching anything else.
 */
export async function listGmailMessageIds(
  accessToken: string,
  input: { query: string; pageToken?: string | null; maxResults?: number },
): Promise<{ ids: string[]; nextPageToken: string | null }> {
  const params = new URLSearchParams({
    maxResults: String(input.maxResults ?? 100),
  });
  if (input.query) params.set("q", input.query);
  if (input.pageToken) params.set("pageToken", input.pageToken);
  const list = await gmailGet<{
    messages?: { id: string }[];
    nextPageToken?: string;
  }>(accessToken, "/messages", params);
  return {
    ids: (list.messages ?? []).map((m) => m.id),
    nextPageToken: list.nextPageToken ?? null,
  };
}

/** One message with its body: the first text/plain and text/html parts. */
export async function getGmailMessage(
  accessToken: string,
  messageId: string,
): Promise<GmailMessageDetail> {
  const message = await gmailGet<GmailMessageResource>(
    accessToken,
    `/messages/${encodeURIComponent(messageId)}`,
    new URLSearchParams({ format: "full" }),
  );

  let text: string | null = null;
  let html: string | null = null;
  const attachments: GmailAttachmentInfo[] = [];
  walk(message.payload, (part) => {
    if (part.filename && part.body?.attachmentId) {
      attachments.push({
        filename: part.filename,
        mimeType: part.mimeType ?? "application/octet-stream",
        size: part.body.size ?? 0,
        partId: part.partId ?? "",
        attachmentId: part.body.attachmentId,
      });
      return;
    }
    const data = part.body?.data;
    if (!data) return;
    if (part.mimeType === "text/plain" && text === null)
      text = decodeBody(data);
    if (part.mimeType === "text/html" && html === null) html = decodeBody(data);
  });

  return {
    ...summarize(message),
    cc: header(message.payload, "Cc"),
    verifiedFrom: verifiedSender(message.payload?.headers ?? []),
    text,
    html,
    attachments,
  };
}

/** The bytes of one attachment, held in memory. */
export async function getGmailAttachment(
  accessToken: string,
  messageId: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const { data } = await gmailGet<{ data?: string }>(
    accessToken,
    `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    new URLSearchParams(),
  );
  if (!data) {
    throw new GmailApiError("Gmail sent no data for that attachment.", 502);
  }
  return new Uint8Array(Buffer.from(data, "base64url"));
}

/**
 * Asks Gmail to publish every change to this mailbox to a Cloud Pub/Sub
 * topic (`projects/<project>/topics/<topic>`). The watch lapses at
 * `expiration` — at most a week out — unless called again; calling it again
 * while one is held simply renews it.
 */
export async function watchGmail(
  accessToken: string,
  topicName: string,
): Promise<{ historyId: string; expiration: Date }> {
  const data = await gmailPost<{ historyId: string; expiration: string }>(
    accessToken,
    "/watch",
    { topicName },
  );
  return {
    historyId: String(data.historyId),
    expiration: new Date(Number(data.expiration)),
  };
}

/** How many history pages one check walks before calling it "new mail". */
const HISTORY_PAGES_MAX = 5;

/**
 * Whether any message arrived since `startHistoryId`, and the cursor to
 * check from next time. Gmail keeps about a week of history; an older
 * cursor throws `GmailApiError` with status 404, and the caller falls back
 * to searching.
 */
export async function gmailMessagesAddedSince(
  accessToken: string,
  startHistoryId: string,
): Promise<{ added: boolean; historyId: string }> {
  let pageToken: string | null = null;
  let historyId = startHistoryId;
  for (let page = 0; page < HISTORY_PAGES_MAX; page++) {
    const params = new URLSearchParams({
      startHistoryId,
      historyTypes: "messageAdded",
      maxResults: "100",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const data = await gmailGet<{
      history?: { messagesAdded?: unknown[] }[];
      historyId?: string;
      nextPageToken?: string;
    }>(accessToken, "/history", params);
    if (data.historyId) historyId = String(data.historyId);
    if (data.history?.some((h) => (h.messagesAdded?.length ?? 0) > 0)) {
      return { added: true, historyId };
    }
    pageToken = data.nextPageToken ?? null;
    if (!pageToken) break;
  }
  return { added: Boolean(pageToken), historyId };
}

/** The mailbox's current history cursor, to check for new mail from now on. */
export async function gmailHistoryId(accessToken: string): Promise<string> {
  const data = await gmailGet<{ historyId: string }>(
    accessToken,
    "/profile",
    new URLSearchParams(),
  );
  return String(data.historyId);
}
