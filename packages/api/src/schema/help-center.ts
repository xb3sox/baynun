import * as z from "zod";

/** Public help center responses (#520), as the web pages read them. */

const helpWorkspaceSchema = z.object({ name: z.string(), slug: z.string() });

const helpItemKindSchema = z.enum(["article", "qa"]);

export const getHelpCenterResponseSchema = z.object({
  workspace: helpWorkspaceSchema,
  supportSlug: z.string().nullish(),
  articles: z.array(
    z.object({
      slug: z.string(),
      title: z.string(),
      kind: helpItemKindSchema,
      updatedAt: z.string(),
    }),
  ),
  /** Null when no search was asked for. */
  results: z
    .array(
      z.object({
        slug: z.string(),
        title: z.string(),
        kind: helpItemKindSchema,
        excerpt: z.string(),
      }),
    )
    .nullable(),
});

export type HelpCenter = z.infer<typeof getHelpCenterResponseSchema>;

export const getHelpArticleResponseSchema = z.object({
  workspace: helpWorkspaceSchema,
  supportSlug: z.string().nullish(),
  article: z.object({
    slug: z.string(),
    title: z.string(),
    kind: helpItemKindSchema,
    updatedAt: z.string(),
    body: z.string().nullable(),
    pairs: z.array(z.object({ question: z.string(), answer: z.string() })),
  }),
});

export type HelpArticle = z.infer<typeof getHelpArticleResponseSchema>;
