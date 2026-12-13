import type { HelpArticle } from "@workspace/api/schema";

const DESCRIPTION_CHARS = 160;

/**
 * The search snippet of a help center item: the start of an article's text
 * (markdown markers dropped) or its first questions, cut at a word.
 */
export const articleDescription = (
  article: Pick<HelpArticle["article"], "body" | "pairs" | "title">,
): string => {
  const source =
    article.body ?? article.pairs.map((pair) => pair.question).join(" ");
  const text = source
    .replace(/[#>*_`~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return article.title;
  if (text.length <= DESCRIPTION_CHARS) return text;
  const cut = text.slice(0, DESCRIPTION_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${(space > DESCRIPTION_CHARS / 2 ? cut.slice(0, space) : cut).trim()}…`;
};
