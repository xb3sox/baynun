import { cache } from "react";

import {
  getHelpArticleResponseSchema,
  getHelpCenterResponseSchema,
} from "@workspace/api/schema";

import { api } from "~/lib/api/server";

import { toPathParam } from "./params";

import type { HelpArticle, HelpCenter } from "@workspace/api/schema";

/**
 * A workspace's public help center (#520), and its search results when a
 * query is given; null when the workspace has nothing published. Deduplicated per request.
 */
export const getHelpCenter = cache(
  async (workspaceSlug: string, query?: string): Promise<HelpCenter | null> => {
    const workspace = toPathParam(workspaceSlug);
    if (!workspace) return null;
    const response: Response = await api.help[":workspaceSlug"].$get({
      param: { workspaceSlug: workspace },
      query: query ? { q: query } : {},
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Help center unavailable");
    return getHelpCenterResponseSchema.parse(await response.json());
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
    const response: Response = await api.help[":workspaceSlug"].articles[
      ":articleSlug"
    ].$get({
      param: { workspaceSlug: workspace, articleSlug: article },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Help article unavailable");
    return getHelpArticleResponseSchema.parse(await response.json());
  },
);
