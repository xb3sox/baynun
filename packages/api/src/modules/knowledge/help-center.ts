import * as z from "zod";

import { and, asc, eq, sql } from "@workspace/db";
import {
  agent,
  dataSource,
  documentChunk,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  HELP_ARTICLE_SLUG_MAX_CHARS,
  HELP_ARTICLE_SLUG_PATTERN,
  HELP_SEARCH_MAX_CHARS,
  HttpStatusCode,
} from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { randomSlugSuffix } from "../agents/slug";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { parseQaChunkContent } from "./parser";

import type { SQL } from "@workspace/db";

/**
 * Help center (#520): a workspace publishes chosen knowledge (pasted
 * articles and Q&A sets) at a public address. Every public read goes
 * through `publishedItem`, so unpublished, unfinished or other workspaces'
 * content is never served or searched.
 */

export const publishSourceInputSchema = z.object({
  published: z.boolean(),
  slug: z
    .string()
    .trim()
    .normalize("NFC")
    .toLowerCase()
    .min(1)
    .max(HELP_ARTICLE_SLUG_MAX_CHARS)
    .regex(HELP_ARTICLE_SLUG_PATTERN)
    .optional(),
});

export const helpCenterQuerySchema = z.object({
  q: z.string().trim().max(HELP_SEARCH_MAX_CHARS).optional(),
});

export type HelpItemKind = "article" | "qa";

/** Room for "-" + suffix inside the slug limit. */
const MAX_BASE_CHARS = 60;
const FALLBACK_SLUG = "article";
const MAX_SLUG_ATTEMPTS = 5;
const MAX_LISTED_ITEMS = 500;
const MAX_SEARCH_RESULTS = 20;
const EXCERPT_CHARS = 240;
const SLUG_INDEX = "data_source_workspace_public_slug_idx";

/**
 * A ready Q&A set, or a ready pasted article whose text is kept, with
 * indexed content (a purged item has none and shows nothing).
 */
export function isPublishableSource(source: {
  type: string;
  status: string;
  totalChunks: number;
  hasArticleBody: boolean;
}): boolean {
  if (source.status !== "ready" || source.totalChunks <= 0) return false;
  return (
    source.type === "qa" || (source.type === "text" && source.hasArticleBody)
  );
}

/**
 * A readable address from a name: lowercase words of letters (Arabic
 * included) and digits. Marks (tashkeel) and tatweel drop out; a name with
 * nothing left gives "article".
 */
export function articleSlugFromName(name: string): string {
  const words = name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{M}ـ]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  const base = Array.from(words)
    .slice(0, MAX_BASE_CHARS)
    .join("")
    .replace(/-+$/g, "");
  return base || FALLBACK_SLUG;
}

/** Published, finished and showable: the one filter every public read uses. */
const publishedItem: SQL = sql`(${dataSource.publishedAt} IS NOT NULL
  AND ${dataSource.publicSlug} IS NOT NULL
  AND ${dataSource.status} = 'ready'
  AND ${dataSource.totalChunks} > 0
  AND (${dataSource.type} = 'qa'
    OR (${dataSource.type} = 'text' AND ${dataSource.articleBody} IS NOT NULL)))`;

/** A source's help center slug while it is publicly shown, else null. */
export const publishedSlugOf = (): SQL<string | null> =>
  sql<
    string | null
  >`CASE WHEN ${publishedItem} THEN ${dataSource.publicSlug} END`;

const kindOf = (type: string): HelpItemKind =>
  type === "qa" ? "qa" : "article";

function isSlugConflict(error: unknown): boolean {
  for (const candidate of [
    error,
    (error as { cause?: unknown } | null)?.cause,
  ]) {
    const pgError = candidate as {
      code?: unknown;
      constraint_name?: unknown;
    } | null;
    if (pgError?.code === "23505") {
      return (
        pgError.constraint_name === undefined ||
        pgError.constraint_name === SLUG_INDEX
      );
    }
  }
  return false;
}

export function notFoundError(message: string): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message,
  });
}

/**
 * Publishes or hides one source of the agent in the path. An explicit slug
 * is kept as given (409 when the workspace already uses it); otherwise the
 * source keeps its earlier address or gets one from its name. Hiding keeps
 * the address, so publishing again restores the same link.
 */
export async function setSourcePublished(input: {
  workspaceId: string;
  agentId: string;
  sourceId: string;
  userId: string;
  published: boolean;
  slug?: string;
  auditMeta: ReturnType<typeof extractRequestAuditMeta>;
}): Promise<{
  id: string;
  publicSlug: string | null;
  publishedAt: Date | null;
}> {
  const [source] = await db
    .select({
      id: dataSource.id,
      name: dataSource.name,
      type: dataSource.type,
      status: dataSource.status,
      totalChunks: dataSource.totalChunks,
      publicSlug: dataSource.publicSlug,
      publishedAt: dataSource.publishedAt,
      hasArticleBody: sql<boolean>`${dataSource.articleBody} is not null`,
    })
    .from(dataSource)
    .where(
      and(
        eq(dataSource.id, input.sourceId),
        eq(dataSource.workspaceId, input.workspaceId),
        eq(dataSource.agentId, input.agentId),
      ),
    )
    .limit(1);
  if (!source) throw notFoundError("Source not found");

  if (input.published && !isPublishableSource(source)) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "knowledge.not_publishable",
      message:
        "Only a ready pasted article or Q&A set can be published to the help center",
    });
  }

  const write = (publicSlug: string | null, publishedAt: Date | null) =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .update(dataSource)
        .set({
          publicSlug,
          publishedAt,
          // Publishing is not a content change: the article's "updated"
          // time and the refresh-failed check both read updatedAt.
          updatedAt: sql`${dataSource.updatedAt}`,
        })
        .where(
          and(
            eq(dataSource.id, source.id),
            eq(dataSource.workspaceId, input.workspaceId),
          ),
        )
        .returning({
          id: dataSource.id,
          publicSlug: dataSource.publicSlug,
          publishedAt: dataSource.publishedAt,
        });
      if (!row) throw notFoundError("Source not found");
      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: "user",
          actorId: input.userId,
          action: publishedAt
            ? "knowledge.source_published"
            : "knowledge.source_unpublished",
          resourceType: "data_source",
          resourceId: source.id,
          ...input.auditMeta,
          diff: { publicSlug },
        },
        tx,
      );
      return row;
    });

  if (!input.published) return write(source.publicSlug, null);

  const publishedAt = source.publishedAt ?? new Date();
  if (input.slug) {
    try {
      return await write(input.slug, publishedAt);
    } catch (error) {
      if (!isSlugConflict(error)) throw error;
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "knowledge.slug_taken",
        message: "This address is already used in the help center",
      });
    }
  }
  if (source.publicSlug) return write(source.publicSlug, publishedAt);

  const base = articleSlugFromName(source.name);
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
    const slug = attempt === 0 ? base : `${base}-${randomSlugSuffix()}`;
    try {
      return await write(slug, publishedAt);
    } catch (error) {
      if (!isSlugConflict(error)) throw error;
    }
  }
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "knowledge.slug_taken",
    message: "This address is already used in the help center",
  });
}

export interface HelpCenterWorkspace {
  id: string;
  name: string;
  slug: string;
}

/** Only route support to the active, published agent of public sources in
 * this workspace. Ambiguous centers must not pick an arbitrary agent. */
export async function publicSupportSlug(
  workspaceId: string,
  articleSlug?: string,
) {
  const matches = await db
    .selectDistinct({ slug: agent.slug })
    .from(dataSource)
    .innerJoin(
      agent,
      and(
        eq(agent.workspaceId, dataSource.workspaceId),
        eq(agent.id, dataSource.agentId),
      ),
    )
    .where(
      and(
        eq(dataSource.workspaceId, workspaceId),
        publishedItem,
        articleSlug ? eq(dataSource.publicSlug, articleSlug) : undefined,
        eq(agent.status, "active"),
        sql`${agent.currentReleaseId} IS NOT NULL`,
      ),
    )
    .limit(2);
  return matches.length === 1 ? (matches[0]?.slug ?? null) : null;
}

/** The workspace behind a public help center address, or null. */
export async function findHelpCenterWorkspace(
  workspaceSlug: string,
): Promise<HelpCenterWorkspace | null> {
  const [found] = await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
    })
    .from(organization)
    .where(eq(organization.slug, workspaceSlug))
    .limit(1);
  return found ?? null;
}

export interface HelpListItem {
  slug: string;
  title: string;
  kind: HelpItemKind;
  updatedAt: Date;
}

/** The workspace's published items, by title. */
export async function listPublishedItems(
  workspaceId: string,
): Promise<HelpListItem[]> {
  const rows = await db
    .select({
      slug: dataSource.publicSlug,
      title: dataSource.name,
      type: dataSource.type,
      updatedAt: dataSource.updatedAt,
    })
    .from(dataSource)
    .where(and(eq(dataSource.workspaceId, workspaceId), publishedItem))
    .orderBy(asc(dataSource.name), asc(dataSource.id))
    .limit(MAX_LISTED_ITEMS);
  return rows.flatMap((row) =>
    row.slug
      ? [
          {
            slug: row.slug,
            title: row.title,
            kind: kindOf(row.type),
            updatedAt: row.updatedAt,
          },
        ]
      : [],
  );
}

export interface HelpItemDetail extends HelpListItem {
  /** A pasted article's text; null for a Q&A set. */
  body: string | null;
  /** A Q&A set's pairs, in order; empty for an article. */
  pairs: { question: string; answer: string }[];
}

/** One published item of the workspace by its address, or null. */
export async function getPublishedItem(
  workspaceId: string,
  slug: string,
): Promise<HelpItemDetail | null> {
  const [item] = await db
    .select({
      id: dataSource.id,
      slug: dataSource.publicSlug,
      title: dataSource.name,
      type: dataSource.type,
      updatedAt: dataSource.updatedAt,
      body: dataSource.articleBody,
    })
    .from(dataSource)
    .where(
      and(
        eq(dataSource.workspaceId, workspaceId),
        eq(dataSource.publicSlug, slug),
        publishedItem,
      ),
    )
    .limit(1);
  if (!item?.slug) return null;

  const kind = kindOf(item.type);
  if (kind === "article") {
    return {
      slug: item.slug,
      title: item.title,
      kind,
      updatedAt: item.updatedAt,
      body: item.body,
      pairs: [],
    };
  }

  // A Q&A set is kept only as its chunks, one pair each, in order.
  const chunks = await db
    .select({ content: documentChunk.content })
    .from(documentChunk)
    .where(
      and(
        eq(documentChunk.workspaceId, workspaceId),
        eq(documentChunk.sourceId, item.id),
      ),
    )
    .orderBy(asc(documentChunk.chunkIndex));
  return {
    slug: item.slug,
    title: item.title,
    kind,
    updatedAt: item.updatedAt,
    body: null,
    pairs: chunks.flatMap((chunk) => {
      const pair = parseQaChunkContent(chunk.content);
      return pair ? [pair] : [];
    }),
  };
}

export interface HelpSearchResult {
  slug: string;
  title: string;
  kind: HelpItemKind;
  excerpt: string;
}

const searchRowSchema = z.object({
  slug: z.string(),
  title: z.string(),
  type: z.string(),
  content: z.string(),
});

/**
 * Full-text search over the published items' chunks, Arabic-normalised by
 * kb_search_query() (migration 0033) exactly like the stored vectors. One
 * result per item, best match first, with the best-matching chunk as excerpt.
 */
export async function searchPublishedItems(
  workspaceId: string,
  query: string,
): Promise<HelpSearchResult[]> {
  if (!query) return [];
  const rows = await db.execute(sql`
    WITH fts_query AS (SELECT kb_search_query(${query}) AS q),
    matches AS (
      SELECT
        ${dataSource.id} AS source_id,
        ${dataSource.publicSlug} AS slug,
        ${dataSource.name} AS title,
        ${dataSource.type}::text AS type,
        ${documentChunk.content} AS content,
        ts_rank_cd(${documentChunk.fts}, fq.q) AS score,
        ROW_NUMBER() OVER (
          PARTITION BY ${dataSource.id}
          ORDER BY ts_rank_cd(${documentChunk.fts}, fq.q) DESC, ${documentChunk.chunkIndex}
        ) AS rank_in_item
      FROM ${documentChunk}
      INNER JOIN ${dataSource} ON ${dataSource.id} = ${documentChunk.sourceId}
      CROSS JOIN fts_query fq
      WHERE ${documentChunk.workspaceId} = ${workspaceId}
        AND ${dataSource.workspaceId} = ${workspaceId}
        AND ${publishedItem}
        AND ${documentChunk.fts} @@ fq.q
    )
    SELECT slug, title, type, content
    FROM matches
    WHERE rank_in_item = 1
    ORDER BY score DESC, title, source_id
    LIMIT ${MAX_SEARCH_RESULTS}
  `);
  return z
    .array(searchRowSchema)
    .parse(rows)
    .map((row) => ({
      slug: row.slug,
      title: row.title,
      kind: kindOf(row.type),
      excerpt: excerptOf(row.type, row.content),
    }));
}

/** A Q&A chunk reads as its pair; other text is cut at a word. */
function excerptOf(type: string, content: string): string {
  const pair = type === "qa" ? parseQaChunkContent(content) : null;
  const text = (pair ? `${pair.question} ${pair.answer}` : content)
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= EXCERPT_CHARS) return text;
  const cut = text.slice(0, EXCERPT_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${(space > EXCERPT_CHARS / 2 ? cut.slice(0, space) : cut).trim()}…`;
}
