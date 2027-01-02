/**
 * The small markdown subset agent replies use (paragraphs, **bold**, `code`,
 * fenced code, - / 1. lists, [links](url), bare URLs, [n] citation markers),
 * built as DOM nodes. Untrusted text only ever reaches the page through
 * text nodes; there is no innerHTML anywhere in the widget.
 */

const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

/** Absolute http(s)/mailto/tel URLs only; anything else (javascript:, data:, relative) is refused. */
export function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    return SAFE_SCHEMES.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** "14 days" stays on one line. Code is left as written: people copy it. */
export const keepUnits = (text: string) =>
  text.includes("`")
    ? text
    : text.replace(/(\d\**) (?=[a-zء-ي])/gi, "$1\u00a0");

const INLINE =
  /`([^`\n]+)`|\[([^\]\n]+)\]\(([^()\s]+)\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|\[(\d{1,3})\]|(https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"،؛؟])/g;
const FENCE = /^\s*```/;
const LIST_ITEM = /^\s*(?:([-*•])|\d{1,3}[.)])\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*)$/;

function appendLink(doc: Document, parent: Node, label: string, href: string) {
  const a = doc.createElement("a");
  a.href = href;
  a.rel = "noopener noreferrer";
  a.target = "_blank";
  a.textContent = label;
  parent.appendChild(a);
}

function renderInline(doc: Document, parent: Node, text: string) {
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index;
    if (start > last) {
      parent.appendChild(doc.createTextNode(text.slice(last, start)));
    }
    last = start + match[0].length;
    const [whole, code, label, href, bold, boldAlt, cite, bare] = match;
    if (code !== undefined) {
      const el = doc.createElement("code");
      el.textContent = code;
      parent.appendChild(el);
    } else if (label !== undefined) {
      const url = safeHref(href ?? "");
      if (url) appendLink(doc, parent, label, url);
      else parent.appendChild(doc.createTextNode(label));
    } else if (bold !== undefined || boldAlt !== undefined) {
      const el = doc.createElement("strong");
      renderInline(doc, el, bold ?? boldAlt ?? "");
      parent.appendChild(el);
    } else if (cite !== undefined) {
      const el = doc.createElement("sup");
      el.className = "cite";
      el.textContent = `[${cite}]`;
      parent.appendChild(el);
    } else {
      const url = safeHref(bare ?? "");
      if (url) appendLink(doc, parent, whole, url);
      else parent.appendChild(doc.createTextNode(whole));
    }
  }
  if (last < text.length) {
    parent.appendChild(doc.createTextNode(text.slice(last)));
  }
}

export function renderMarkdown(
  doc: Document,
  source: string,
): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const lines = keepUnits(source).replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  let list: HTMLElement | null = null;

  const block = (tag: string) => {
    const el = doc.createElement(tag);
    el.dir = "auto";
    frag.appendChild(el);
    return el;
  };
  const flush = () => {
    if (paragraph.length === 0) return;
    const p = block("p");
    paragraph.forEach((line, i) => {
      if (i > 0) p.appendChild(doc.createElement("br"));
      renderInline(doc, p, line);
    });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (FENCE.test(line)) {
      flush();
      list = null;
      const body: string[] = [];
      while (++i < lines.length && !FENCE.test(lines[i] ?? "")) {
        body.push(lines[i] ?? "");
      }
      const pre = doc.createElement("pre");
      pre.dir = "ltr";
      const code = doc.createElement("code");
      code.textContent = body.join("\n");
      pre.appendChild(code);
      frag.appendChild(pre);
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      flush();
      const tag = item[1] ? "UL" : "OL";
      if (list?.tagName !== tag) list = block(tag);
      const li = doc.createElement("li");
      li.dir = "auto";
      renderInline(doc, li, item[2] ?? "");
      list.appendChild(li);
      continue;
    }
    list = null;
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const strong = doc.createElement("strong");
      renderInline(doc, strong, heading[1] ?? "");
      block("p").appendChild(strong);
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return frag;
}
