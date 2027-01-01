import { h } from "./dom";

/** A cited source as the widget shows it under a reply. */
export interface SourceRef {
  name: string;
  /** Its public help center page, when the workspace published it (#520). */
  url: string | null;
}

/** Only `/help/<workspace>/<item>`: never another path, host or scheme. */
const ARTICLE_PATH = /^\/help\/[^/?#\\]+\/[^/?#\\]+$/;

const field = (item: object, key: string): unknown =>
  key in item ? Reflect.get(item, key) : undefined;

/**
 * The cited sources of a stored reply, once per name, linked to their help
 * center page (in the widget's language) when the server gives one.
 */
export function sourceRefs(raw: unknown, articleBase: string): SourceRef[] {
  if (!Array.isArray(raw)) return [];
  const byName = new Map<string, SourceRef>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const name = field(item, "sourceName");
    if (typeof name !== "string" || !name) continue;
    const path = field(item, "articlePath");
    const url =
      typeof path === "string" && ARTICLE_PATH.test(path)
        ? `${articleBase}${path}`
        : null;
    const known = byName.get(name);
    if (!known) byName.set(name, { name, url });
    else if (!known.url) known.url = url;
  }
  return [...byName.values()];
}

/**
 * The cited sources under a reply (#293): a page mark and the name. A
 * published one is a pill that opens its page; the others are plain text.
 */
export function sourcePills(
  refs: SourceRef[],
  label: string,
  mark: () => Element,
): HTMLDivElement {
  const box = h("div", "src", { dir: "auto" });
  // Read as "Sources: A, B": the label and separators are for screen
  // readers (and the DOM text); the pills carry the names.
  box.append(h("span", "sr", {}, `${label}: `));
  refs.forEach(({ name, url }, index) => {
    if (index > 0) box.append(h("span", "sr", {}, ", "));
    const pill = url
      ? h("a", "sc", {
          href: url,
          target: "_blank",
          rel: "noopener noreferrer",
        })
      : h("span", "sc");
    pill.append(mark(), h("bdi", "", {}, name));
    box.append(pill);
  });
  return box;
}
