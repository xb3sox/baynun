// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { remarkHtmlAsText, safeHref } from "./policy";
import { SafeMarkdown } from "./safe-markdown";

const renderAs = (source: string, streaming: boolean) => {
  const html = renderToStaticMarkup(
    <SafeMarkdown streaming={streaming}>{source}</SafeMarkdown>,
  );
  const host = document.createElement("div");
  host.innerHTML = html;
  return { html, host };
};

describe("safeHref", () => {
  it.each([
    "https://example.com/a?b=1",
    "http://example.com",
    "mailto:help@example.com",
    "tel:+966500000000",
  ])("allows %s", (href) => {
    expect(safeHref(href)).toBe(new URL(href).href);
  });

  it.each([
    "javascript:alert(1)",
    " JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "irc://irc.example.com/x",
    "blob:https://example.com/1",
    "/relative/path",
    "//evil.example.com",
    "#top",
    undefined,
  ])("refuses %s", (href) => {
    expect(safeHref(href)).toBeNull();
  });
});

describe("remarkHtmlAsText", () => {
  it("turns nested html nodes into text", () => {
    const tree = {
      type: "root",
      children: [
        { type: "html", value: "<div>" },
        { type: "paragraph", children: [{ type: "html", value: "<b>" }] },
      ],
    };
    remarkHtmlAsText()(tree);
    expect(JSON.stringify(tree)).not.toContain('"html"');
  });
});

describe.each([
  ["saved", false],
  ["streaming", true],
])("SafeMarkdown (%s)", (_mode, streaming) => {
  const render = (source: string) => renderAs(source, streaming);

  it("never requests a remote tracking image", () => {
    const { html, host } = render(
      "Hi ![x](https://evil.example/?q=secret) and ![y](//evil.example/y.png)",
    );
    expect(host.querySelector("img")).toBeNull();
    expect(html).not.toContain("evil.example");
    expect(html).not.toMatch(/rel="preload"/);
    expect(host.textContent).toContain("x");
  });

  it("refuses data: images", () => {
    const { host } = render("![d](data:image/png;base64,iVBORw0KGgo=)");
    expect(host.querySelector("img")).toBeNull();
  });

  it.each([
    ["javascript", "[x](javascript:alert(1))"],
    ["entity-encoded javascript", "[x](java&#x73;cript:alert(1))"],
    ["data", "[x](data:text/html,<script>alert(1)</script>)"],
    ["relative", "[x](/api/admin)"],
    ["irc", "[x](irc://irc.example.com/room)"],
  ])("renders a %s link as plain text", (_label, source) => {
    const { host } = render(source);
    expect(host.querySelector("a")).toBeNull();
    expect(host.querySelector("button")).toBeNull();
    expect(host.textContent).toContain("x");
  });

  it.each([
    ["[site](https://example.com/a)", "https://example.com/a"],
    ["<https://example.com/auto>", "https://example.com/auto"],
    ["see https://example.com/bare", "https://example.com/bare"],
    ["[mail](mailto:help@example.com)", "mailto:help@example.com"],
    ["[call](tel:+966500000000)", "tel:+966500000000"],
  ])("renders %s as a hardened external link", (source, href) => {
    const { host } = render(source);
    const link = host.querySelector("a");
    expect(link?.getAttribute("href")).toBe(href);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
  });

  it("shows raw HTML as text", () => {
    const { host } = render(
      'Hello <b>bold</b> <img src=x onerror="alert(1)"> <script>alert(1)</script>\n\n<div onclick="x()">block</div>',
    );
    expect(host.querySelector("b, img, script, [onclick]")).toBeNull();
    expect(host.textContent).toContain("<b>bold</b>");
    expect(host.textContent).toContain('<div onclick="x()">block</div>');
  });

  it("never turns a half-typed tag into an element", () => {
    const { host } = render("Loading <img src=https://evil.example/x");
    expect(host.querySelector("img")).toBeNull();
  });

  it("renders tables without controls and with direction-aware headers", () => {
    const { host } = render("| الاسم | السعر |\n| --- | --- |\n| قهوة | 12 |");
    expect(host.querySelector("button")).toBeNull();
    const th = host.querySelector("th");
    expect(th?.className).toContain("text-start");
    expect(th?.className).not.toContain("text-left");
  });

  it("keeps translated copy and download on code blocks", () => {
    const { host } = render("```js\nlet a = 1\n```");
    const titles = [...host.querySelectorAll("button")].map((b) => b.title);
    // No i18n instance in tests, so the translation keys come back as-is.
    expect(titles).toEqual(["download", "copy"]);
  });

  it("resolves direction per block and isolates links", () => {
    const { host } = render(
      "Hello Sara, order Baynun-42 is ready\n\nمرحبا، اتصل على [+966500000000](tel:+966500000000)",
    );
    const [en, ar] = [...host.querySelectorAll("p")];
    expect(en?.closest("[dir]")?.getAttribute("dir")).toBe("ltr");
    expect(ar?.closest("[dir]")?.getAttribute("dir")).toBe("rtl");
    expect(ar?.querySelector("a")?.getAttribute("dir")).toBe("auto");
  });

  it("isolates phones, emails and order IDs but leaves code alone", () => {
    const { host } = render(
      "اتصل على +966 50 123 4567 بخصوص الطلب ORD-1042\n\n`ORD-1042`\n\n```\n+966 50 123 4567\n```",
    );
    const isolated = [...host.querySelectorAll("bdi")].map(
      (bdi) => bdi.textContent,
    );
    expect(isolated).toEqual(["+966 50 123 4567", "ORD-1042"]);
    expect(host.querySelector("code bdi, pre bdi")).toBeNull();
  });
});

describe("SafeMarkdown saved messages", () => {
  it("keeps single line breaks and leaves code untouched", () => {
    const { host } = renderAs(
      "Pickup: Gate 2\nHours: 9-5\n\n```\na\nb\n```",
      false,
    );
    const p = host.querySelector("p");
    expect(p?.querySelectorAll("br")).toHaveLength(1);
    expect(p?.textContent).toBe("Pickup: Gate 2\nHours: 9-5");
    expect(host.querySelector("pre br, code br")).toBeNull();
    expect(host.querySelector("pre")?.textContent).toContain("ab");
  });

  it("keeps every character of a saved reply", () => {
    const { host } = renderAs("Loading <img src=example.png", false);
    expect(host.textContent).toContain("Loading <img src=example.png");
  });
});
