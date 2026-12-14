import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";

import { and, eq, sql } from "@workspace/db";
import { dataSource } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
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
  validate,
} from "../../../middleware";
import { extractRequestAuditMeta } from "../../audit/service";
import { enqueueInlineSource } from "../../knowledge/router";
import {
  connectNotion,
  disconnectNotion,
  readNotionAccessToken,
} from "./connection";
import {
  buildNotionAuthorizeUrl,
  createNotionState,
  exchangeNotionCode,
  listNotionPages,
  NOTION_SOURCE_INTEGRATION,
  notionPageIdSchema,
  readNotionPage,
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

const callbackQuerySchema = z.object({
  code: z.string().min(1).max(1024),
  state: z.string().min(1).max(2048),
});

const importSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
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

/** The agent's source already imported from this Notion page, if any. */
async function findImportedSource(
  workspaceId: string,
  agentId: string,
  pageId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(
      and(
        eq(dataSource.workspaceId, workspaceId),
        eq(dataSource.agentId, agentId),
        sql`${dataSource.metadata}->>'integration' = ${NOTION_SOURCE_INTEGRATION}`,
        sql`${dataSource.metadata}->>'externalId' = ${pageId}`,
      ),
    )
    .limit(1);
  return row?.id;
}

/** Browser redirect target registered as the Notion integration's redirect URI. */
export const notionCallbackRouter = new Hono().get(
  "/callback",
  requireNotionEnabled,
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
    return c.redirect(`${config.baseUrl}/dashboard?notion=connected`, 302);
  },
);

/** Workspace-scoped Notion endpoints: /organizations/:id/integrations/notion */
export const notionRouter = new Hono()
  .use(requireNotionEnabled)
  .use(enforceAuth)
  .use((c, next) =>
    enforceOrganizationPermission({
      organizationId: c.req.param("id"),
      permissions: { knowledge: ["create"] },
    })(c, next),
  )
  .post("/authorize", async (c) => {
    const config = getNotionConfig();
    const state = createNotionState(
      { workspaceId: c.req.param("id") ?? "", userId: c.var.user.id },
      config.clientSecret,
    );
    const url = buildNotionAuthorizeUrl({
      clientId: config.clientId,
      redirectUri: config.redirectUri,
      state,
    });
    return c.json({ url });
  })
  .get("/", async (c) => {
    const accessToken = await readNotionAccessToken(c.req.param("id") ?? "");
    return c.json({ isConnected: accessToken !== null });
  })
  .get("/pages", async (c) => {
    const accessToken = await requireAccessToken(c.req.param("id") ?? "");
    const pages = await listNotionPages(accessToken, notionHttpDepsForTest);
    return c.json({ pages });
  })
  .post("/import", validate("json", importSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const { agentId, pageIds } = c.req.valid("json");
    const accessToken = await requireAccessToken(workspaceId);
    const results: Array<
      | { pageId: string; status: "queued"; sourceId: string; jobId: string }
      | { pageId: string; status: "empty" }
    > = [];
    for (const pageId of new Set(pageIds)) {
      const page = await readNotionPage(
        accessToken,
        pageId,
        notionHttpDepsForTest,
      );
      if (!page.content) {
        results.push({ pageId: page.id, status: "empty" });
        continue;
      }
      // Importing a page again replaces the text of its source.
      const sourceId = await findImportedSource(workspaceId, agentId, page.id);
      const queued = await enqueueInlineSource({
        workspaceId,
        agentId,
        actor: { type: "user", id: c.var.user.id },
        auditMeta: extractRequestAuditMeta(c),
        body: {
          name: page.title.slice(0, KNOWLEDGE_MAX_NAME_CHARS),
          type: "text",
          contentType: "text/markdown",
          content: page.content.slice(0, KNOWLEDGE_MAX_INLINE_CHARS),
          sourceId,
        },
        extraMetadata: {
          integration: NOTION_SOURCE_INTEGRATION,
          externalId: page.id,
          externalUrl: page.url,
        },
      });
      results.push({ pageId: page.id, status: "queued", ...queued });
    }
    return c.json({ results }, 202);
  })
  .delete("/", async (c) => {
    const removed = await disconnectNotion({
      workspaceId: c.req.param("id") ?? "",
      userId: c.var.user.id,
      requestMeta: extractRequestAuditMeta(c),
    });
    if (!removed) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "notion.not_connected",
        message: "Notion is not connected for this workspace",
      });
    }
    return c.json({ disconnected: true, sources: removed.sources });
  });
