// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { keepUnits, renderMarkdown, safeHref } from "./markdown";

const render = (source: string) => {
  const host = document.createElement("div");
  host.appendChild(renderMarkdown(document, source));
  return host;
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
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "/relative/path",
    "//evil.example.com",
    "not a url",
  ])("refuses %j", (href) => {
    expect(safeHref(href)).toBeNull();
  });
});

describe("renderMarkdown", () => {
  it("never parses HTML in the text", () => {
    const host = render(
      '<img src=x onerror="alert(1)"> <script>alert(1)</script> **<b>bold</b>**',
    );
    expect(host.querySelector("img, script, b")).toBeNull();
    expect(host.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(host.querySelector("strong")?.textContent).toBe("<b>bold</b>");
  });

  it("renders safe links with noopener and a new tab", () => {
    const link = render(
      "See [the docs](https://example.com/docs).",
    ).querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://example.com/docs");
    expect(link?.rel).toBe("noopener noreferrer");
    expect(link?.target).toBe("_blank");
    expect(link?.textContent).toBe("the docs");
  });

  it("drops unsafe link targets but keeps the label", () => {
    const host = render(
      "[click](javascript:void0) and [x](data:text/html,hi) [y](/local)",
    );
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).toBe("click and x y");
  });

  it("never links a javascript: URL written with parentheses", () => {
    const host = render("[click](javascript:alert(1)) javascript:alert(1)");
    expect(host.querySelector("a")).toBeNull();
  });

  it("autolinks bare URLs without trailing punctuation", () => {
    const link = render("زر https://example.com/path، ثم عد.").querySelector(
      "a",
    );
    expect(link?.getAttribute("href")).toBe("https://example.com/path");
  });

  it("renders bold, inline code, citations and lists", () => {
    const host = render(
      "**Plans** use `code` [1]\n\n- one\n- two\n\n1. first\n2. second",
    );
    expect(host.querySelector("strong")?.textContent).toBe("Plans");
    expect(host.querySelector("code")?.textContent).toBe("code");
    expect(host.querySelector("sup.cite")?.textContent).toBe("[1]");
    expect(
      [...host.querySelectorAll("ul li")].map((li) => li.textContent),
    ).toEqual(["one", "two"]);
    expect(host.querySelectorAll("ol li")).toHaveLength(2);
  });

  it("keeps fenced code verbatim and left-to-right", () => {
    const pre = render("```\n<b>x</b> **y**\n```").querySelector("pre");
    expect(pre?.dir).toBe("ltr");
    expect(pre?.textContent).toBe("<b>x</b> **y**");
    expect(pre?.querySelector("b, strong")).toBeNull();
  });

  it("marks every block dir=auto for mixed Arabic and English", () => {
    const host = render("مرحبًا Baynun 2024\n\nHello عربي");
    const paragraphs = [...host.querySelectorAll("p")];
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs.every((p) => p.dir === "auto")).toBe(true);
  });

  it("turns single newlines into line breaks", () => {
    expect(render("a\nb").querySelectorAll("p br")).toHaveLength(1);
  });
});

describe("keepUnits", () => {
  it.each([
    ["within 14 days", "within 14\u00a0days"],
    ["within **14** days", "within **14**\u00a0days"],
    ["خلال **14 يومًا** من", "خلال **14\u00a0يومًا** من"],
  ])("joins the number and its unit in %s", (text, joined) => {
    expect(keepUnits(text)).toBe(joined);
  });

  it.each(["1. First\n2. Second", "3 - 5", "run `sleep 5 now`"])(
    "leaves %j as written",
    (text) => {
      expect(keepUnits(text)).toBe(text);
    },
  );

  it("reaches the bubble", () => {
    expect(render("- **14** days").textContent).toBe("14\u00a0days");
  });
});
