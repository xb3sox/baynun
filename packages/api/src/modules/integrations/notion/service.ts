/**
 * Notion knowledge connector (issue #513), slice 1: OAuth connect, list the
 * pages the owner shared with the integration, and read a page as text.
 * Every call goes through safe HTTP to api.notion.com; tests pass a fake.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { safeHttpRequest } from "../../core/safe-http";
import { INTEGRATION_SECRET_PREFIX } from "../../tools/secrets-vault";
import { parseJson } from "../salla/service";

import type { SafeHttpDeps } from "../../core/safe-http";

const NOTION_HOST = "api.notion.com";
const NOTION_API = `https://${NOTION_HOST}/v1`;
export const NOTION_VERSION = "2022-06-28";
const STATE_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1_048_576;
/** Nested blocks read under a page; deeper ones are skipped. */
const MAX_BLOCK_DEPTH = 3;
/** Blocks read per page, so one huge page cannot run a job for minutes. */
const MAX_BLOCKS_PER_PAGE = 2000;
export const MAX_NOTION_PAGES_LISTED = 100;

/** The `integration` value on knowledge sources imported from Notion. */
export const NOTION_SOURCE_INTEGRATION = "notion";
export const NOTION_SECRET_PREFIX = `${INTEGRATION_SECRET_PREFIX}notion:`;
export const NOTION_ACCESS_TOKEN_SECRET = `${NOTION_SECRET_PREFIX}access_token`;

export interface NotionHttpDeps {
  safeHttpDeps?: SafeHttpDeps;
}

const stateSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  nonce: z.string().min(1),
  expiresAt: z.number(),
});

export type NotionOAuthState = z.infer<typeof stateSchema>;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  workspace_id: z.string().nullish(),
  workspace_name: z.string().nullish(),
});

export interface NotionToken {
  accessToken: string;
  notionWorkspaceId: string | null;
  notionWorkspaceName: string | null;
}

const richTextSchema = z.array(z.object({ plain_text: z.string() }));

const pageSchema = z.object({
  object: z.literal("page"),
  id: z.string().min(1),
  url: z.string().optional(),
  last_edited_time: z.string().optional(),
  properties: z
    .record(
      z.string(),
      z.looseObject({ type: z.string(), title: richTextSchema.optional() }),
    )
    .optional(),
});

const searchResponseSchema = z.object({
  results: z.array(z.unknown()),
});

const blockSchema = z.looseObject({
  id: z.string().min(1),
  type: z.string(),
  has_children: z.boolean().optional(),
});

const blockListSchema = z.object({
  results: z.array(blockSchema),
  has_more: z.boolean(),
  next_cursor: z.string().nullable(),
});

type NotionBlock = z.infer<typeof blockSchema>;

export interface NotionPageSummary {
  id: string;
  title: string;
  url: string | null;
  lastEditedAt: string | null;
}

/** Notion page ids: 32 hex digits, with or without dashes. */
export const notionPageIdSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i);

/** A page id in Notion's canonical form: lowercase, dashed 8-4-4-4-12. */
export function normalizeNotionPageId(pageId: string): string {
  const hex = pageId.trim().replaceAll("-", "").toLowerCase();
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function sign(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payload, "utf8").digest();
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createNotionState(
  input: { workspaceId: string; userId: string },
  secret: string,
  now: number = Date.now(),
): string {
  const state: NotionOAuthState = {
    ...input,
    nonce: randomBytes(16).toString("base64url"),
    expiresAt: now + STATE_TTL_MS,
  };
  const payload = Buffer.from(JSON.stringify(state), "utf8").toString(
    "base64url",
  );
  return `${payload}.${sign(payload, secret).toString("base64url")}`;
}

export function verifyNotionState(
  rawState: string,
  secret: string,
  now: number = Date.now(),
): NotionOAuthState {
  const invalid = new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "notion.invalid_state",
    message: "Notion OAuth state is invalid or expired",
  });
  const [payload, signature, extra] = rawState.split(".");
  if (!payload || !signature || extra !== undefined) throw invalid;
  if (!safeEqual(Buffer.from(signature, "base64url"), sign(payload, secret))) {
    throw invalid;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw invalid;
  }
  const parsed = stateSchema.safeParse(decoded);
  if (!parsed.success || parsed.data.expiresAt < now) throw invalid;
  return parsed.data;
}

export function buildNotionAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(`${NOTION_API}/oauth/authorize`);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("owner", "user");
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  return url.toString();
}

export async function exchangeNotionCode(
  input: {
    code: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
  },
  deps: NotionHttpDeps = {},
): Promise<NotionToken> {
  const basic = Buffer.from(
    `${input.clientId}:${input.clientSecret}`,
    "utf8",
  ).toString("base64");
  const response = await notionRequest(
    {
      path: "/oauth/token",
      method: "POST",
      authorization: `Basic ${basic}`,
      body: {
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: input.redirectUri,
      },
    },
    deps,
  );
  const parsed = parseJson(response.bodyBuffer, tokenResponseSchema);
  if (response.status !== 200 || !parsed) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "notion.token_exchange_failed",
      message: `Notion token exchange failed with HTTP ${response.status}`,
    });
  }
  return {
    accessToken: parsed.access_token,
    notionWorkspaceId: parsed.workspace_id ?? null,
    notionWorkspaceName: parsed.workspace_name ?? null,
  };
}

/**
 * Revokes the token at Notion, best effort: false when Notion refuses or
 * cannot be reached (the local copy is already gone).
 */
export async function revokeNotionToken(
  input: { accessToken: string; clientId: string; clientSecret: string },
  deps: NotionHttpDeps = {},
): Promise<boolean> {
  const basic = Buffer.from(
    `${input.clientId}:${input.clientSecret}`,
    "utf8",
  ).toString("base64");
  try {
    const response = await notionRequest(
      {
        path: "/oauth/revoke",
        method: "POST",
        authorization: `Basic ${basic}`,
        body: { token: input.accessToken },
      },
      deps,
    );
    return response.status === 200;
  } catch {
    return false;
  }
}

/** The pages the owner shared with the integration, newest edits first. */
export async function listNotionPages(
  accessToken: string,
  deps: NotionHttpDeps = {},
): Promise<NotionPageSummary[]> {
  const response = await notionRequest(
    {
      path: "/search",
      method: "POST",
      authorization: `Bearer ${accessToken}`,
      body: {
        filter: { property: "object", value: "page" },
        sort: { direction: "descending", timestamp: "last_edited_time" },
        page_size: MAX_NOTION_PAGES_LISTED,
      },
    },
    deps,
  );
  const parsed = parseJson(response.bodyBuffer, searchResponseSchema);
  if (response.status !== 200 || !parsed) throw notionFailed(response.status);
  return parsed.results.flatMap((result) => {
    const page = pageSchema.safeParse(result);
    return page.success ? [toPageSummary(page.data)] : [];
  });
}

/** One page's title and its blocks as Markdown-ish text. */
export async function readNotionPage(
  accessToken: string,
  pageId: string,
  deps: NotionHttpDeps = {},
): Promise<NotionPageSummary & { content: string }> {
  const parsedId = notionPageIdSchema.safeParse(pageId);
  if (!parsedId.success) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "notion.invalid_page_id",
      message: "Invalid Notion page id",
    });
  }
  const id = parsedId.data;
  const response = await notionRequest(
    {
      path: `/pages/${encodeURIComponent(id)}`,
      method: "GET",
      authorization: `Bearer ${accessToken}`,
    },
    deps,
  );
  const page = parseJson(response.bodyBuffer, pageSchema);
  if (response.status === 404) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "notion.page_not_found",
      message: "The Notion page was not found or is not shared",
    });
  }
  if (response.status !== 200 || !page) throw notionFailed(response.status);

  const lines: string[] = [];
  const budget = { remaining: MAX_BLOCKS_PER_PAGE };
  await appendBlocks(accessToken, page.id, 0, lines, budget, deps);
  return {
    ...toPageSummary(page),
    content: lines.join("\n").trim(),
  };
}

async function appendBlocks(
  accessToken: string,
  blockId: string,
  depth: number,
  lines: string[],
  budget: { remaining: number },
  deps: NotionHttpDeps,
): Promise<void> {
  let cursor: string | null = null;
  do {
    if (budget.remaining <= 0) return;
    const query = new URLSearchParams({ page_size: "100" });
    if (cursor) query.set("start_cursor", cursor);
    const response = await notionRequest(
      {
        path: `/blocks/${encodeURIComponent(blockId)}/children?${query}`,
        method: "GET",
        authorization: `Bearer ${accessToken}`,
      },
      deps,
    );
    const list = parseJson(response.bodyBuffer, blockListSchema);
    if (response.status !== 200 || !list) throw notionFailed(response.status);
    for (const block of list.results) {
      if (budget.remaining <= 0) return;
      budget.remaining -= 1;
      const line = blockToText(block, depth);
      if (line !== null) lines.push(line);
      if (block.has_children && depth + 1 < MAX_BLOCK_DEPTH) {
        await appendBlocks(
          accessToken,
          block.id,
          depth + 1,
          lines,
          budget,
          deps,
        );
      }
    }
    cursor = list.has_more ? list.next_cursor : null;
  } while (cursor);
}

const BLOCK_PREFIX: Record<string, string> = {
  heading_1: "# ",
  heading_2: "## ",
  heading_3: "### ",
  bulleted_list_item: "- ",
  numbered_list_item: "1. ",
  quote: "> ",
};

/** A block's text, or null for blocks without text (images, dividers). */
export function blockToText(block: NotionBlock, depth = 0): string | null {
  const value = block[block.type];
  if (typeof value !== "object" || value === null) return null;
  const richText = richTextSchema.safeParse(
    (value as Record<string, unknown>).rich_text,
  );
  if (!richText.success) return null;
  const text = richText.data
    .map((part) => part.plain_text)
    .join("")
    .trim();
  if (!text) return null;
  const indent = "  ".repeat(depth);
  if (block.type === "to_do") {
    const checked = (value as Record<string, unknown>).checked === true;
    return `${indent}- [${checked ? "x" : " "}] ${text}`;
  }
  if (block.type === "code") return `${indent}\`\`\`\n${text}\n\`\`\``;
  return `${indent}${BLOCK_PREFIX[block.type] ?? ""}${text}`;
}

function toPageSummary(page: z.infer<typeof pageSchema>): NotionPageSummary {
  const titleProperty = Object.values(page.properties ?? {}).find(
    (property) => property.type === "title",
  );
  const title =
    titleProperty?.title
      ?.map((part) => part.plain_text)
      .join("")
      .trim() || "Untitled";
  return {
    id: page.id,
    title,
    url: page.url ?? null,
    lastEditedAt: page.last_edited_time ?? null,
  };
}

function notionFailed(status: number): HttpException {
  if (status === 401) {
    return new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "notion.unauthorized",
      message: "Notion refused the token; connect Notion again",
    });
  }
  return new HttpException(HttpStatusCode.BAD_GATEWAY, {
    code: "notion.request_failed",
    message: `Notion request failed with HTTP ${status}`,
  });
}

async function notionRequest(
  input: {
    path: string;
    method: "GET" | "POST";
    authorization: string;
    body?: unknown;
  },
  deps: NotionHttpDeps,
) {
  return safeHttpRequest(
    {
      url: `${NOTION_API}${input.path}`,
      method: input.method,
      headers: {
        authorization: input.authorization,
        "notion-version": NOTION_VERSION,
        accept: "application/json",
        ...(input.body === undefined
          ? {}
          : { "content-type": "application/json" }),
      },
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      requireHttps: true,
      allowedHosts: [NOTION_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_RESPONSE_BYTES,
    },
    deps.safeHttpDeps,
  );
}
