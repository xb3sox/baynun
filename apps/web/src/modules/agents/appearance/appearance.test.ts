import { describe, expect, it } from "vitest";

import {
  buildBrandingPatch,
  canHidePoweredBy,
  DEFAULT_WIDGET_COLOR,
  isHexColor,
  toAppearanceDraft,
  widgetColors,
} from "./appearance";

describe("widget appearance", () => {
  it("fills defaults the widget would use when nothing is saved", () => {
    expect(toAppearanceDraft(undefined)).toEqual({
      primaryColor: DEFAULT_WIDGET_COLOR,
      position: "bottom-right",
      theme: "light",
      avatarUrl: "",
      showPoweredBy: true,
    });
    expect(
      toAppearanceDraft({
        primaryColor: "#112233",
        position: "bottom-left",
        theme: "auto",
        avatarUrl: "https://cdn.example.com/logo.png",
        showPoweredBy: false,
      }),
    ).toEqual({
      primaryColor: "#112233",
      position: "bottom-left",
      theme: "auto",
      avatarUrl: "https://cdn.example.com/logo.png",
      showPoweredBy: false,
    });
  });

  it("validates hex colours like the API", () => {
    expect(isHexColor("#a1B2c3")).toBe(true);
    for (const bad of ["", "#abc", "a1b2c3", "#a1b2c3d4", "#gggggg"]) {
      expect(isHexColor(bad)).toBe(false);
    }
  });

  it("sends only the fields that changed", () => {
    const saved = toAppearanceDraft({ primaryColor: "#112233" });
    expect(buildBrandingPatch(saved, saved)).toEqual({ ok: true, patch: {} });
    expect(
      buildBrandingPatch(saved, {
        ...saved,
        primaryColor: "#AABBCC",
        position: "bottom-left",
      }),
    ).toEqual({
      ok: true,
      patch: { primaryColor: "#aabbcc", position: "bottom-left" },
    });
  });

  it("trims the logo url and clears it with null", () => {
    const saved = toAppearanceDraft({
      avatarUrl: "https://cdn.example.com/a.png",
    });
    expect(
      buildBrandingPatch(saved, {
        ...saved,
        avatarUrl: " https://cdn.example.com/b.png ",
      }),
    ).toEqual({
      ok: true,
      patch: { avatarUrl: "https://cdn.example.com/b.png" },
    });
    expect(buildBrandingPatch(saved, { ...saved, avatarUrl: "  " })).toEqual({
      ok: true,
      patch: { avatarUrl: null },
    });
  });

  it("sends the badge setting only when it changed", () => {
    const saved = toAppearanceDraft(undefined);
    expect(
      buildBrandingPatch(saved, { ...saved, showPoweredBy: false }),
    ).toEqual({ ok: true, patch: { showPoweredBy: false } });
  });

  it("sends the theme only when it changed", () => {
    const saved = toAppearanceDraft(undefined);
    expect(buildBrandingPatch(saved, { ...saved, theme: "dark" })).toEqual({
      ok: true,
      patch: { theme: "dark" },
    });
  });

  it("reads the badge entitlement, and treats a missing one as not allowed", () => {
    expect(canHidePoweredBy({ limits: { allowHidePoweredBy: true } })).toBe(
      true,
    );
    expect(canHidePoweredBy({ limits: { allowHidePoweredBy: false } })).toBe(
      false,
    );
    expect(canHidePoweredBy({ limits: {} })).toBe(false);
    expect(canHidePoweredBy(null)).toBe(false);
  });

  it("rejects an invalid colour or a non-http logo url", () => {
    const saved = toAppearanceDraft(undefined);
    expect(
      buildBrandingPatch(saved, { ...saved, primaryColor: "red" }),
    ).toEqual({ ok: false, error: "color" });
    expect(
      buildBrandingPatch(saved, { ...saved, avatarUrl: "javascript:alert(1)" }),
    ).toEqual({ ok: false, error: "logo" });
    expect(
      buildBrandingPatch(saved, { ...saved, avatarUrl: "not a url" }),
    ).toEqual({ ok: false, error: "logo" });
  });
});

describe("widgetColors", () => {
  it("has a colour of its own in each theme until one is chosen", () => {
    expect(widgetColors(null, false)).toMatchObject({
      "--p": DEFAULT_WIDGET_COLOR.toLowerCase(),
      "--op": "#ffffff",
    });
    expect(widgetColors(null, true)["--p"]).not.toBe(
      widgetColors(null, false)["--p"],
    );
  });

  it("keeps a chosen colour in both themes, with text that can be read", () => {
    const light = widgetColors("#fff27a", false);
    expect(widgetColors("#fff27a", true)["--p"]).toBe(light["--p"]);
    expect(light["--op"]).not.toBe("#ffffff");
    // Pale on white: an edge shows where it ends. Not needed on dark.
    expect(light["--edge"]).toBe(light["--in"]);
    expect(widgetColors("#fff27a", true)["--edge"]).toBe("transparent");
  });
});
