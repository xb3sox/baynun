import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ArabicFontPreload } from "./arabic-font-preload";
import { preloadBodyFont } from "./base";

const route = vi.hoisted(() => ({ segments: [] as string[] }));
const preload = vi.hoisted(() =>
  vi.fn<(href: string, options?: { fetchPriority?: string }) => void>(),
);

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));
vi.mock("next/navigation", () => ({
  useSelectedLayoutSegments: () => route.segments,
}));
vi.mock("react-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-dom")>()),
  preload,
}));

const FONTS = { regular: "/400", medium: "/500", bold: "/700" };
const loaded = (locale: string, ...segments: string[]) => {
  route.segments = segments;
  renderToStaticMarkup(<ArabicFontPreload locale={locale} fonts={FONTS} />);
  return preload.mock.calls.map(([href]) => href);
};
const priorities = (locale: string, ...segments: string[]) => {
  loaded(locale, ...segments);
  return preload.mock.calls.map(([, options]) => options?.fetchPriority);
};

describe("Arabic font files", () => {
  beforeEach(() => preload.mockClear());

  it("come early on every Arabic page", () => {
    expect(loaded("ar", "(marketing)")).toEqual(["/400", "/500", "/700"]);
  });

  it.each(["dashboard", "chat", "help", "admin", "demo"])(
    "come early on the English %s, which shows what customers wrote",
    (part) => {
      expect(loaded("en", part)).toEqual(["/400", "/500", "/700"]);
    },
  );

  it("bring only the weights the English sign-in uses", () => {
    expect(loaded("en", "auth")).toEqual(["/400", "/500"]);
  });

  it.each([[["(marketing)"]], [["(marketing)", "pricing"]], [[]]])(
    "stay away from an English public page (%s)",
    (segments) => {
      expect(loaded("en", ...segments)).toEqual([]);
    },
  );

  it("let the medium weight of a public Arabic page wait for the first paint", () => {
    expect(priorities("ar", "(marketing)", "pricing")).toEqual([
      undefined,
      "low",
      undefined,
    ]);
  });

  it("let the bold weight of the Arabic home page wait too", () => {
    expect(priorities("ar", "(marketing)")).toEqual([undefined, "low", "low"]);
  });

  it.each([
    ["ar", "auth"],
    ["ar", "dashboard"],
    ["en", "dashboard"],
  ])("hold no weight back on %s %s", (locale, part) => {
    expect(priorities(locale, part)).toEqual([undefined, undefined, undefined]);
  });

  it("send the body text's weight ahead on Arabic pages only", () => {
    preloadBodyFont("en");
    expect(preload).not.toHaveBeenCalled();
    preloadBodyFont("ar");
    expect(preload).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("IBMPlexSansArabic-Regular"),
      { as: "font", type: "font/woff2", crossOrigin: "anonymous" },
    );
  });
});
