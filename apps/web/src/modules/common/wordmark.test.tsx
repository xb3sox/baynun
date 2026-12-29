import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { Logo, Wordmark } from "./wordmark";

// The mark is an SVG file that only the bundler can import.
vi.mock("@workspace/ui-web/icons", () => ({ Icons: { Logo: "svg" } }));

/** Text a font would draw: everything outside the screen-reader name. */
const drawnText = (markup: string) =>
  markup
    .replace(/<span class="sr-only">[^<]*<\/span>/g, "")
    .replace(/<[^>]*>/g, "");

/** Which language's outline the markup draws. */
const language = (name: string) =>
  /data-name="(ar|en)"/.exec(
    renderToStaticMarkup(<Wordmark name={name} />),
  )?.[1];

describe("wordmark", () => {
  it.each([
    ["ar", "بَيْنُون"],
    ["en", "Baynun"],
  ])("%s name is outlines, so no web font can change it", (_locale, name) => {
    for (const markup of [
      renderToStaticMarkup(<Wordmark name={name} />),
      renderToStaticMarkup(<Logo name={name} />),
    ]) {
      expect(drawnText(markup)).toBe("");
      expect(markup).toContain(`<span class="sr-only">${name}</span>`);
      expect(markup).toMatch(/<svg[^>]*aria-hidden/);
    }
  });

  it("draws a different outline per language", () => {
    expect(language("بَيْنُون")).toBe("ar");
    expect(language("Baynun")).toBe("en");
  });
});
