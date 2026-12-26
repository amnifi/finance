import {
  and,
  eq,
  inArray,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { AiUnavailableError } from "@/lib/ai/chat";
import { embed, embeddingTarget } from "@/lib/ai/embed";
import { db } from "@/lib/db";
import {
  type FinanceEmbeddingSource,
  financeCategories,
  financeCategoryRules,
  financeEmbeddings,
  financeRecurringBills,
  financeSettlementItems,
  financeSubscriptions,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { newFinanceEmbeddingId } from "@/lib/ids";
import { isCustomProvider } from "@/lib/settings/ai";
import type { AiTarget } from "@/lib/settings/store";
import { aiLimitReached } from "./ai-limit";
import { categoryPath } from "./categories";
import {
  categoryRuleText,
  categoryText,
  contentHash,
  EMBED_BATCH,
  EMBED_PER_RUN,
  NEIGHBOURS,
  type Neighbour,
  pairKey,
  recurringBillText,
  SAME_PAYEE_SIMILARITY,
  SAME_SUBSCRIPTION_SIMILARITY,
  SEARCH_CATEGORY_LIMIT,
  SEARCH_CATEGORY_MIN_SIMILARITY,
  SEARCH_LIMIT,
  searchHits,
  settlementItemText,
  subscriptionText,
  transactionText,
} from "./embeddings";

/**
 * Keeps `finance_embeddings` current and answers the questions asked of it.
 * The worker calls `syncFinanceEmbeddings`; everything else here reads, and
 * reads nothing when no embedding model is set up, so every caller works
 * the same as before embeddings existed.
 */

const e = financeEmbeddings;

/** The source column that names each source's row. */
const SOURCE_COLUMN = {
  transaction: e.transactionId,
  category: e.categoryId,
  category_rule: e.categoryRuleId,
  settlement_item: e.settlementItemId,
  recurring_bill: e.recurringBillId,
  subscription: e.subscriptionId,
} as const satisfies Record<FinanceEmbeddingSource, unknown>;

const SOURCE_KEY = {
  transaction: "transactionId",
  category: "categoryId",
  category_rule: "categoryRuleId",
  settlement_item: "settlementItemId",
  recurring_bill: "recurringBillId",
  subscription: "subscriptionId",
} as const satisfies Record<
  FinanceEmbeddingSource,
  keyof typeof e.$inferInsert
>;

type Stored = {
  embeddingId: string | null;
  model: string | null;
  hash: string | null;
};

type Work = Stored & {
  source: FinanceEmbeddingSource;
  sourceId: string;
  userId: string;
  text: string;
};

const stored = {
  embeddingId: e.id,
  model: e.model,
  hash: e.contentHash,
};

/**
 * Transactions are the one source that grows without bound, so only those
 * changed since they were last compared are read. The rest are a few dozen
 * rows an owner and are compared in full, which also catches a category
 * whose parent was renamed.
 */
async function loadWork(model: string): Promise<Work[]> {
  const t = financeTransactions;
  const [transactions, categories, rules, items, bills, subscriptions] =
    await Promise.all([
      db
        .select({
          id: t.id,
          userId: t.userId,
          direction: t.direction,
          counterparty: t.counterparty,
          description: t.description,
          notes: t.notes,
          ...stored,
        })
        .from(t)
        .leftJoin(e, eq(e.transactionId, t.id))
        .where(
          and(
            ne(t.status, "ignored"),
            or(isNull(e.id), ne(e.model, model), lt(e.updatedAt, t.updatedAt)),
          ),
        )
        .orderBy(sql`${t.occurredAt} desc`)
        .limit(EMBED_PER_RUN * 4),
      db
        .select({
          id: financeCategories.id,
          userId: financeCategories.userId,
          parentId: financeCategories.parentId,
          kind: financeCategories.kind,
          name: financeCategories.name,
          ...stored,
        })
        .from(financeCategories)
        .leftJoin(e, eq(e.categoryId, financeCategories.id)),
      db
        .select({
          id: financeCategoryRules.id,
          userId: financeCategoryRules.userId,
          merchantKey: financeCategoryRules.merchantKey,
          ...stored,
        })
        .from(financeCategoryRules)
        .leftJoin(e, eq(e.categoryRuleId, financeCategoryRules.id)),
      db
        .select({
          id: financeSettlementItems.id,
          userId: financeSettlementItems.userId,
          section: financeSettlementItems.section,
          name: financeSettlementItems.name,
          notes: financeSettlementItems.notes,
          ...stored,
        })
        .from(financeSettlementItems)
        .leftJoin(e, eq(e.settlementItemId, financeSettlementItems.id)),
      db
        .select({
          id: financeRecurringBills.id,
          userId: financeRecurringBills.userId,
          name: financeRecurringBills.name,
          ...stored,
        })
        .from(financeRecurringBills)
        .leftJoin(e, eq(e.recurringBillId, financeRecurringBills.id)),
      db
        .select({
          id: financeSubscriptions.id,
          userId: financeSubscriptions.userId,
          label: financeSubscriptions.label,
          merchantKey: financeSubscriptions.merchantKey,
          ...stored,
        })
        .from(financeSubscriptions)
        .leftJoin(e, eq(e.subscriptionId, financeSubscriptions.id)),
    ]);

  const work = (
    source: FinanceEmbeddingSource,
    row: Stored & { id: string; userId: string },
    text: string,
  ): Work => ({
    source,
    sourceId: row.id,
    userId: row.userId,
    text,
    embeddingId: row.embeddingId,
    model: row.model,
    hash: row.hash,
  });

  return [
    ...categories.map((row) =>
      work(
        "category",
        row,
        categoryText(
          categoryPath(
            categories.filter((c) => c.userId === row.userId),
            row.id,
          ),
          row.kind,
        ),
      ),
    ),
    ...rules.map((row) =>
      work("category_rule", row, categoryRuleText(row.merchantKey)),
    ),
    ...items.map((row) =>
      work("settlement_item", row, settlementItemText(row)),
    ),
    ...bills.map((row) =>
      work("recurring_bill", row, recurringBillText(row.name)),
    ),
    ...subscriptions.map((row) =>
      work("subscription", row, subscriptionText(row.label, row.merchantKey)),
    ),
    ...transactions.map((row) =>
      work("transaction", row, transactionText(row)),
    ),
  ];
}

/** A source row deleted while it was being embedded. */
function isForeignKeyViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } })?.cause;
  return (
    (error as { code?: unknown })?.code === "23503" || cause?.code === "23503"
  );
}

async function store(
  model: string,
  source: FinanceEmbeddingSource,
  rows: { work: Work; vector: number[] }[],
) {
  const values = rows.map(({ work, vector }) => ({
    id: newFinanceEmbeddingId(),
    userId: work.userId,
    source,
    [SOURCE_KEY[source]]: work.sourceId,
    model,
    contentHash: contentHash(work.text),
    embedding: vector,
    updatedAt: new Date(),
  }));
  const upsert = (batch: typeof values) =>
    db
      .insert(e)
      .values(batch)
      .onConflictDoUpdate({
        target: SOURCE_COLUMN[source],
        set: {
          model,
          contentHash: sql`excluded.content_hash`,
          embedding: sql`excluded.embedding`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
  try {
    await upsert(values);
  } catch (error) {
    if (!isForeignKeyViolation(error)) throw error;
    // One row went away meanwhile: keep the rest, drop that one.
    for (const value of values) {
      await upsert([value]).catch((inner: unknown) => {
        if (!isForeignKeyViolation(inner)) throw inner;
      });
    }
  }
}

export type EmbeddingSyncStats = {
  embedded: number;
  unchanged: number;
  /** Rows still waiting, for the next run. */
  left: number;
  error: string | null;
};

/**
 * Embeds what is new or changed, up to `EMBED_PER_RUN` rows, and marks the
 * rest as compared. Nothing happens until a site admin picks an embedding
 * model. A provider failure stops the run and is reported; what was stored
 * before it is kept.
 */
export async function syncFinanceEmbeddings(): Promise<EmbeddingSyncStats> {
  const stats: EmbeddingSyncStats = {
    embedded: 0,
    unchanged: 0,
    left: 0,
    error: null,
  };
  const target = await embeddingTarget();
  if (!target) return stats;

  const model = embeddingIdentity(target);
  const all = await loadWork(model);
  const unchanged: string[] = [];
  const changed: Work[] = [];
  for (const work of all) {
    if (
      work.embeddingId &&
      work.model === model &&
      work.hash === contentHash(work.text)
    ) {
      unchanged.push(work.embeddingId);
    } else {
      changed.push(work);
    }
  }

  if (unchanged.length > 0) {
    // Only transactions are read by `updatedAt`; touching the rest is
    // harmless and keeps this one statement.
    await db
      .update(e)
      .set({ updatedAt: new Date() })
      .where(inArray(e.id, unchanged));
    stats.unchanged = unchanged.length;
  }

  const now = changed.slice(0, EMBED_PER_RUN);
  stats.left = changed.length - now.length;
  try {
    for (let i = 0; i < now.length; i += EMBED_BATCH) {
      const batch = now.slice(i, i + EMBED_BATCH);
      const vectors = await embed(
        target,
        batch.map((w) => w.text),
      );
      const bySource = new Map<
        FinanceEmbeddingSource,
        { work: Work; vector: number[] }[]
      >();
      batch.forEach((work, index) => {
        const list = bySource.get(work.source) ?? [];
        list.push({ work, vector: vectors[index] });
        bySource.set(work.source, list);
      });
      for (const [source, rows] of bySource) {
        await store(model, source, rows);
      }
      stats.embedded += batch.length;
    }
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) throw error;
    stats.error = error.message;
    stats.left += now.length - stats.embedded;
  }
  return stats;
}

const list = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

const asVector = (vector: readonly number[]) =>
  sql`${JSON.stringify(vector)}::vector`;

// Two compatible hosts may use the same model id for unrelated vectors.
function embeddingIdentity(target: AiTarget) {
  return isCustomProvider(target.provider)
    ? JSON.stringify([target.provider, target.baseUrl, target.model])
    : target.model;
}

/** The embedding model's name, or null when there is none to read by. */
async function currentModel(): Promise<string | null> {
  const target = await embeddingTarget();
  return target ? embeddingIdentity(target) : null;
}

/**
 * Each transaction's nearest neighbours that already carry a category: the
 * owner's filed transactions, their merchant rules, settlement lines and
 * recurring bills. A transaction not yet embedded has none.
 */
export async function filedNeighbours(
  ownerId: string,
  transactionIds: readonly string[],
): Promise<Map<string, Neighbour[]>> {
  const found = new Map<string, Neighbour[]>();
  const model = await currentModel();
  if (!model || transactionIds.length === 0) return found;
  const result = await db.execute<{
    id: string;
    category_id: string;
    source: FinanceEmbeddingSource;
    similarity: number;
  }>(sql`
    with filed as (
      select f.id, f.source, f.embedding,
        coalesce(t.category_id, r.category_id, si.category_id, rb.category_id) as category_id
      from finance_embeddings f
      left join finance_transactions t
        on t.id = f.transaction_id and t.status = 'confirmed'
      left join finance_category_rules r on r.id = f.category_rule_id
      left join finance_settlement_items si on si.id = f.settlement_item_id
      left join finance_recurring_bills rb on rb.id = f.recurring_bill_id
      where f.user_id = ${ownerId} and f.model = ${model}
        and f.source in ('transaction', 'category_rule', 'settlement_item', 'recurring_bill')
    )
    select q.transaction_id as id, n.category_id, n.source, n.similarity
    from finance_embeddings q
    cross join lateral (
      select filed.category_id, filed.source,
        1 - (filed.embedding <=> q.embedding) as similarity
      from filed
      where filed.category_id is not null and filed.id <> q.id
      order by filed.embedding <=> q.embedding
      limit ${NEIGHBOURS}
    ) n
    where q.user_id = ${ownerId} and q.model = ${model}
      and q.transaction_id in (${list(transactionIds)})
  `);
  for (const row of result.rows) {
    const neighbours = found.get(row.id) ?? [];
    neighbours.push({
      categoryId: row.category_id,
      source: row.source,
      similarity: Number(row.similarity),
    });
    found.set(row.id, neighbours);
  }
  return found;
}

/** Query vectors already asked for, so paging through results asks once. */
const queryCache = new Map<string, number[]>();
const QUERY_CACHE_SIZE = 100;

async function queryVector(ownerId: string, text: string) {
  const target = await embeddingTarget();
  if (!target) return null;
  const model = embeddingIdentity(target);
  const key = `${model}\n${text}`;
  const cached = queryCache.get(key);
  if (cached) return { model, vector: cached };
  // Over the hour's share, search works on the words alone.
  if (await aiLimitReached("search", ownerId)) return null;
  try {
    const [vector] = await embed(target, [text]);
    if (queryCache.size >= QUERY_CACHE_SIZE) {
      queryCache.delete(queryCache.keys().next().value as string);
    }
    queryCache.set(key, vector);
    return { model, vector };
  } catch (error) {
    // Search still works on the words alone.
    if (error instanceof AiUnavailableError) return null;
    throw error;
  }
}

export type SemanticMatches = {
  transactionIds: string[];
  categoryIds: string[];
};

/**
 * What a search means rather than what it spells: transactions whose words
 * are close to the query, and the categories it names ("eating out" finds
 * what is filed under Restaurants). Null when no embedding model is set up
 * or the provider can't be reached.
 */
export async function semanticMatches(
  ownerId: string,
  query: string,
): Promise<SemanticMatches | null> {
  const text = query.trim();
  if (!text) return null;
  const asked = await queryVector(ownerId, text);
  if (!asked) return null;
  const nearest = (source: FinanceEmbeddingSource, limit: number): SQL => sql`
    select coalesce(transaction_id, category_id) as id,
      1 - (embedding <=> ${asVector(asked.vector)}) as similarity
    from finance_embeddings
    where user_id = ${ownerId} and model = ${asked.model} and source = ${source}
    order by embedding <=> ${asVector(asked.vector)}
    limit ${limit}
  `;
  const [transactions, categories] = await Promise.all([
    db.execute<{ id: string; similarity: number }>(
      nearest("transaction", SEARCH_LIMIT * 2),
    ),
    db.execute<{ id: string; similarity: number }>(
      nearest("category", SEARCH_CATEGORY_LIMIT * 3),
    ),
  ]);
  const read = (rows: { id: string; similarity: number }[]) =>
    rows.map((r) => ({ id: r.id, similarity: Number(r.similarity) }));
  return {
    transactionIds: searchHits(read(transactions.rows)).map((r) => r.id),
    categoryIds: searchHits(
      read(categories.rows),
      SEARCH_CATEGORY_LIMIT,
      SEARCH_CATEGORY_MIN_SIMILARITY,
    ).map((r) => r.id),
  };
}

/**
 * Of these pairs of transactions, the ones whose words say they were paid
 * to the same payee, however differently the two records spell it. Keys are
 * `pairKey`.
 */
export async function samePayeePairs(
  ownerId: string,
  pairs: readonly (readonly [string, string])[],
): Promise<Set<string>> {
  const same = new Set<string>();
  const model = await currentModel();
  if (!model || pairs.length === 0) return same;
  const result = await db.execute<{ a: string; b: string }>(sql`
    select a.transaction_id as a, b.transaction_id as b
    from (values ${sql.join(
      pairs.map(([x, y]) => sql`(${x}, ${y})`),
      sql`, `,
    )}) as p(x, y)
    join finance_embeddings a
      on a.transaction_id = p.x and a.user_id = ${ownerId} and a.model = ${model}
    join finance_embeddings b
      on b.transaction_id = p.y and b.user_id = ${ownerId} and b.model = ${model}
    where 1 - (a.embedding <=> b.embedding) >= ${SAME_PAYEE_SIMILARITY}
  `);
  for (const row of result.rows) same.add(pairKey(row.a, row.b));
  return same;
}

/**
 * For recurring payments the owner has not decided on, the decided
 * subscription each one is, when its latest payment reads as that payee
 * under another spelling. `latest` maps a recurring payment's merchant key
 * to its latest transaction; the answer maps it to the decided key.
 */
export async function subscriptionAliases(
  ownerId: string,
  latest: ReadonlyMap<string, string>,
): Promise<Map<string, string>> {
  const aliases = new Map<string, string>();
  const model = await currentModel();
  if (!model || latest.size === 0) return aliases;
  const keyOf = new Map([...latest].map(([key, id]) => [id, key]));
  const result = await db.execute<{ id: string; merchant_key: string }>(sql`
    select q.transaction_id as id, s.merchant_key
    from finance_embeddings q
    cross join lateral (
      select f.subscription_id, f.embedding
      from finance_embeddings f
      where f.user_id = q.user_id and f.model = q.model and f.source = 'subscription'
      order by f.embedding <=> q.embedding
      limit 1
    ) n
    join finance_subscriptions s on s.id = n.subscription_id
    where q.user_id = ${ownerId} and q.model = ${model}
      and q.transaction_id in (${list([...latest.values()])})
      and 1 - (n.embedding <=> q.embedding) >= ${SAME_SUBSCRIPTION_SIMILARITY}
  `);
  for (const row of result.rows) {
    const key = keyOf.get(row.id);
    if (key && key !== row.merchant_key) aliases.set(key, row.merchant_key);
  }
  return aliases;
}
