import { cache } from "react";

import {
  getHelpArticleResponseSchema,
  getHelpCenterResponseSchema,
} from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/server";

import { toPathParam } from "./params";

import type { HelpArticle, HelpCenter } from "@workspace/api/schema";

/**
 * A workspace's public help center (#520), and its search results when a
 * query is given; null when the workspace has nothing published (or any
 * failure: the page shows not found). Deduplicated per request.
 */
export const getHelpCenter = cache(
  async (workspaceSlug: string, query?: string): Promise<HelpCenter | null> => {
    const workspace = toPathParam(workspaceSlug);
    if (!workspace) return null;
    try {
      return await handle(api.help[":workspaceSlug"].$get, {
        schema: getHelpCenterResponseSchema,
        throwOnError: false,
      })({
        param: { workspaceSlug: workspace },
        query: query ? { q: query } : {},
      });
    } catch {
      return null;
    }
  },
);

/** One published article or Q&A set; null when it is not public. */
export const getHelpArticle = cache(
  async (
    workspaceSlug: string,
    articleSlug: string,
  ): Promise<HelpArticle | null> => {
    const workspace = toPathParam(workspaceSlug);
    const article = toPathParam(articleSlug);
    if (!workspace || !article) return null;
    try {
      return await handle(
        api.help[":workspaceSlug"].articles[":articleSlug"].$get,
        { schema: getHelpArticleResponseSchema, throwOnError: false },
      )({ param: { workspaceSlug: workspace, articleSlug: article } });
    } catch {
      return null;
    }
  },
);
