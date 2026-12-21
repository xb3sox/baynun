/**
 * Plain-text search over help articles. Every query word must appear in the
 * article; title hits rank above description/tag/FAQ hits, which rank above
 * body hits. Arabic letter variants (أ/إ/آ → ا, ة → ه, ى → ي) and diacritics
 * are folded so people find articles however they type.
 */
export const searchDocs = <T extends SearchableDoc>(
  docs: T[],
  query: string,
): T[] => {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (!words.length) return docs;

  return docs
    .map((doc, index) => ({ doc, index, score: scoreDoc(doc, words) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ doc }) => doc);
};

const scoreDoc = (doc: SearchableDoc, words: string[]) => {
  const title = normalize(doc.title);
  const summary = normalize(
    [
      doc.description,
      ...doc.tags,
      ...doc.faq.flatMap(({ q, a }) => [q, a]),
    ].join(" "),
  );
  const body = normalize(doc.content);

  let score = 0;
  for (const word of words) {
    if (title.includes(word)) score += 3;
    else if (summary.includes(word)) score += 2;
    else if (body.includes(word)) score += 1;
    else return 0;
  }
  return score;
};

const normalize = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{Z}]+/gu, " ")
    .replace(/ک/g, "ك")
    .replace(/ی/g, "ي")
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي");

export interface SearchableDoc {
  title: string;
  description: string;
  content: string;
  tags: string[];
  faq: { q: string; a: string }[];
}
