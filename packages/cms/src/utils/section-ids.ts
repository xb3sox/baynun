interface MdastNode {
  type: string;
  depth?: number;
  data?: { hProperties?: Record<string, unknown> };
  children?: MdastNode[];
}

/** The anchor of the nth (1-based) `##` section, shared with the page TOC. */
export const sectionId = (index: number) => `section-${index}`;

/**
 * Remark plugin: gives every `##` heading a stable id (`section-1`, …) in
 * document order, so a table of contents built from the raw text can link to
 * it. Ids are positional, not slugs, so Arabic headings get clean anchors.
 */
export const remarkSectionIds = () => (tree: unknown) => {
  if (!isMdastNode(tree)) return;
  let index = 0;
  // Top-level headings only, the same ones `getSectionHeadings` reads.
  for (const node of tree.children ?? []) {
    if (node.type !== "heading" || node.depth !== 2) continue;
    index += 1;
    node.data = {
      ...node.data,
      hProperties: { ...node.data?.hProperties, id: sectionId(index) },
    };
  }
};

const isMdastNode = (value: unknown): value is MdastNode =>
  typeof value === "object" && value !== null && "type" in value;

export interface SectionHeading {
  readonly id: string;
  readonly title: string;
}

/** Inline Markdown that should not show in a TOC entry. */
const stripInline = (text: string) =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .trim();

/**
 * The top-level `##` headings of an MDX body, in order, with the ids
 * `remarkSectionIds` gives them. Fenced code, quotes and lists are skipped.
 */
export const getSectionHeadings = (content: string): SectionHeading[] => {
  const headings: SectionHeading[] = [];
  let fence: string | null = null;
  for (const line of content.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length)
        fence = null;
      continue;
    }
    const match = fence
      ? null
      : /^ {0,3}##[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (match?.[1]) {
      headings.push({
        id: sectionId(headings.length + 1),
        title: stripInline(match[1]),
      });
    }
  }
  return headings;
};
