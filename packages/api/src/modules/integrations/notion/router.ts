import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";

import {
  HttpStatusCode,
  KNOWLEDGE_MAX_INLINE_CHARS,
  KNOWLEDGE_MAX_NAME_CHARS,
  NodeEnv,
} from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../../env";
import {
  enforceAuth,
  enforceOrganizationPermission,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../../middleware";
import { extractRequestAuditMeta } from "../../audit/service";
import { enqueueInlineSource } from "../../knowledge/router";
import { returnToStartOnFailure } from "../connect-return";
import {
  connectorReturnPathSchema,
  connectorReturnUrl,
} from "../connector-oauth-state";
import {
  connectorImportGuard,
  connectorNotConnected,
  findConnectorSource,
  removeConnectorSource,
} from "../knowledge-connector";
import {
  connectNotion,
  disconnectNotion,
  NOTION_CONNECTOR,
  readNotionAccessToken,
  readNotionGrant,
} from "./connection";
import {
  buildNotionAuthorizeUrl,
  createNotionState,
  exchangeNotionCode,
  listNotionPages,
  normalizeNotionPageId,
  NOTION_SOURCE_INTEGRATION,
  notionPageIdSchema,
  readNotionPage,
  revokeNotionToken,
  verifyNotionState,
} from "./service";

import type { NotionHttpDeps } from "./service";

const CALLBACK_PATH = "/api/integrations/notion/callback";
/** Pages one import request reads; each becomes one knowledge source. */
const MAX_PAGES_PER_IMPORT = 20;

let notionEnabledTestOverride: boolean | null = null;
let notionHttpDepsForTest: NotionHttpDeps = {};

/** The Notion connector (issue #513) ships dark: on only with the flag. */
export function isNotionKnowledgeEnabled(): boolean {
  return (notionEnabledTestOverride ?? env.NOTION_KNOWLEDGE_ENABLED) === true;
}

/** Test hooks; ignored in production. */
export function setNotionKnowledgeForTest(input: {
  enabled?: boolean | null;
  httpDeps?: NotionHttpDeps;
}): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  if (input.enabled !== undefined) notionEnabledTestOverride = input.enabled;
  if (input.httpDeps) notionHttpDepsForTest = input.httpDeps;
}

/** While the flag is off, every Notion route answers like a missing one. */
const requireNotionEnabled = createMiddleware(async (c, next) => {
  if (!isNotionKnowledgeEnabled()) return c.notFound();
  await next();
});

/** Where the browser comes back to (default: the dashboard). */
const authorizeSchema = z.object({
  returnPath: connectorReturnPathSchema.optional(),
});

const callbackQuerySchema = z.object({
  code: z.string().min(1).max(1024),
  state: z.string().min(1).max(2048),
});

const importSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
  /** Re-read on this schedule (hourly/daily/weekly: plans that allow it). */
  syncSchedule: z.enum(["manual", "hourly", "daily", "weekly"]).optional(),
  pageIds: z.array(notionPageIdSchema).min(1).max(MAX_PAGES_PER_IMPORT),
});

interface NotionAppConfig {
  clientId: string;
  clientSecret: string;
  baseUrl: string;
  redirectUri: string;
}

function getNotionConfig(): NotionAppConfig {
  if (!env.NOTION_CLIENT_ID || !env.NOTION_CLIENT_SECRET || !env.URL) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "notion.unconfigured",
      message: "Notion app credentials are not configured",
    });
  }
  const baseUrl = env.URL.replace(/\/+$/, "");
  return {
    clientId: env.NOTION_CLIENT_ID,
    clientSecret: env.NOTION_CLIENT_SECRET,
    baseUrl,
    redirectUri: `${baseUrl}${CALLBACK_PATH}`,
  };
}

function readCallback(query: Record<string, string>) {
  const config = getNotionConfig();
  const parsed = callbackQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "notion.invalid_callback",
      message: "Notion callback is missing its code or state",
    });
  }
  const state = verifyNotionState(parsed.data.state, config.clientSecret);
  return { config, state, code: parsed.data.code };
}

async function requireAccessToken(workspaceId: string): Promise<string> {
  const accessToken = await readNotionAccessToken(workspaceId);
  if (!accessToken) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "notion.not_connected",
      message: "Notion is not connected for this workspace",
    });
  }
  return accessToken;
}

/** Browser redirect target registered as the Notion integration's redirect URI. */
export const notionCallbackRouter = new Hono().get(
  "/callback",
  requireNotionEnabled,
  // An expired state still names the page to go back to (`now` = 0).
  returnToStartOnFailure(
    "notion",
    (raw) =>
      verifyNotionState(raw, getNotionConfig().clientSecret, 0).returnPath ??
      "/dashboard",
  ),
  enforceAuth,
  (c, next) =>
    enforceOrganizationPermission({
      organizationId: readCallback(c.req.query()).state.workspaceId,
      permissions: { knowledge: ["create"] },
    })(c, next),
  async (c) => {
    const { config, state, code } = readCallback(c.req.query());
    const userId = c.var.user.id;
    if (state.userId !== userId) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "notion.invalid_state",
        message: "Notion OAuth was started by a different user",
      });
    }
    const token = await exchangeNotionCode(
      {
        code,
        redirectUri: config.redirectUri,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
      },
      notionHttpDepsForTest,
    );
    await connectNotion({
      workspaceId: state.workspaceId,
      userId,
      token,
      requestMeta: extractRequestAuditMeta(c),
    });
    return c.redirect(connectorReturnUrl(config.baseUrl, state, "notion"), 302);
  },
);

const canManageKnowledge = createMiddleware((c, next) =>
  enforceOrganizationPermission({
    organizationId: c.req.param("id"),
    permissions: { knowledge: ["create"] },
  })(c, next),
);

/** Workspace-scoped Notion endpoints: /organizations/:id/integrations/notion */
export const notionRouter = new Hono()
  // Status first, before the flag check: while the flag is off it answers
  // `available: false` (not 404), so the dashboard hides the card without a
  // failed request. Every other route answers 404 while off.
  .get("/", enforceAuth, canManageKnowledge, async (c) => {
    const available = isNotionKnowledgeEnabled();
    const isConnected =
      available &&
      (await readNotionAccessToken(c.req.param("id") ?? "")) !== null;
    return c.json({ available, isConnected });
  })
  .use(requireNotionEnabled)
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .use(canManageKnowledge)
  .post("/authorize", validate("json", authorizeSchema), async (c) => {
    const config = getNotionConfig();
    const state = createNotionState(
      {
        workspaceId: c.req.param("id") ?? "",
        userId: c.var.user.id,
        returnPath: c.req.valid("json").returnPath,
      },
      config.clientSecret,
    );
    const url = buildNotionAuthorizeUrl({
      clientId: config.clientId,
      redirectUri: config.redirectUri,
      state,
    });
    return c.json({ url });
  })
  .get("/pages", async (c) => {
    const accessToken = await requireAccessToken(c.req.param("id") ?? "");
    const pages = await listNotionPages(accessToken, notionHttpDepsForTest);
    return c.json({ pages });
  })
  .post("/import", validate("json", importSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const { agentId, syncSchedule, pageIds } = c.req.valid("json");
    // One grant for the whole request; each source is added only while the
    // workspace still holds it.
    const grant = await readNotionGrant(workspaceId);
    if (!grant) throw connectorNotConnected(NOTION_CONNECTOR);
    const results: ImportResult[] = [];
    // Dashed and undashed forms of one id are one page.
    for (const pageId of new Set(pageIds.map(normalizeNotionPageId))) {
      try {
        results.push(
          await importPage({
            workspaceId,
            agentId,
            syncSchedule,
            pageId,
            grant,
            userId: c.var.user.id,
            auditMeta: extractRequestAuditMeta(c),
          }),
        );
      } catch (error) {
        // One page failing (not shared, rate limited, still indexing, a
        // plan limit) does not hide what the others did.
        if (!(error instanceof HttpException)) throw error;
        results.push({
          pageId,
          status: "failed",
          code: error.code ?? "notion.import_failed",
        });
      }
    }
    return c.json({ results }, 202);
  })
  .delete("/", async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const accessToken = await readNotionAccessToken(workspaceId);
    const removed = await disconnectNotion({
      workspaceId,
      userId: c.var.user.id,
      requestMeta: extractRequestAuditMeta(c),
    });
    if (!removed) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "notion.not_connected",
        message: "Notion is not connected for this workspace",
      });
    }
    // After the commit, best effort: the token is gone here either way.
    const isRevoked =
      accessToken !== null &&
      env.NOTION_CLIENT_ID !== undefined &&
      env.NOTION_CLIENT_SECRET !== undefined &&
      (await revokeNotionToken(
        {
          accessToken,
          clientId: env.NOTION_CLIENT_ID,
          clientSecret: env.NOTION_CLIENT_SECRET,
        },
        notionHttpDepsForTest,
      ));
    return c.json({ disconnected: true, sources: removed.sources, isRevoked });
  });

type ImportResult =
  | { pageId: string; status: "queued"; sourceId: string; jobId: string }
  | { pageId: string; status: "empty" | "removed" }
  | { pageId: string; status: "failed"; code: string };

/**
 * Reads one page and queues it as a knowledge source (or removes its source
 * when the page is now empty). Either happens under the connection lock and
 * only while the workspace holds the grant the page was read with, so an
 * import racing a disconnect (or a reconnect) never re-creates removed
 * sources.
 */
async function importPage(input: {
  workspaceId: string;
  agentId: string;
  syncSchedule?: "manual" | "hourly" | "daily" | "weekly";
  pageId: string;
  grant: { token: string; revision: string };
  userId: string;
  auditMeta: { ipAddress: string | null; userAgent: string | null };
}): Promise<ImportResult> {
  const page = await readNotionPage(
    input.grant.token,
    input.pageId,
    notionHttpDepsForTest,
  );
  // Importing a page again replaces the text of its source.
  const sourceId = await findConnectorSource(NOTION_CONNECTOR, {
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    externalId: page.id,
  });
  if (!page.content) {
    // A page emptied in Notion takes its old text out of knowledge too.
    const isRemoved =
      sourceId !== undefined &&
      (await removeConnectorSource(NOTION_CONNECTOR, {
        workspaceId: input.workspaceId,
        sourceId,
        revision: input.grant.revision,
        userId: input.userId,
        auditMeta: input.auditMeta,
      }));
    return { pageId: page.id, status: isRemoved ? "removed" : "empty" };
  }
  const queued = await enqueueInlineSource({
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    actor: { type: "user", id: input.userId },
    auditMeta: input.auditMeta,
    body: {
      name: page.title.slice(0, KNOWLEDGE_MAX_NAME_CHARS),
      type: "text",
      contentType: "text/markdown",
      content: page.content.slice(0, KNOWLEDGE_MAX_INLINE_CHARS),
      sourceId,
      syncSchedule: input.syncSchedule,
    },
    // Added only while the workspace still holds this grant.
    guard: connectorImportGuard(NOTION_CONNECTOR, input.workspaceId, {
      revision: input.grant.revision,
      newItem: sourceId
        ? undefined
        : { agentId: input.agentId, externalId: page.id },
    }),
    extraMetadata: {
      integration: NOTION_SOURCE_INTEGRATION,
      externalId: page.id,
      externalUrl: page.url,
    },
  });
  return { pageId: page.id, status: "queued", ...queued };
}
