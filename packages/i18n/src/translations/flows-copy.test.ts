import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue #494: the flow builder's copy. Arabic strings carry no Latin
 * letters (placeholders aside) and use the glossary's محادثة, and the
 * templates' button labels fit a WhatsApp reply button (20 characters).
 */

type Tree = { [key: string]: string | Tree };

const flows = (locale: string): Tree => {
  const root = JSON.parse(
    readFileSync(join(__dirname, locale, "dashboard.json"), "utf8"),
  ) as Tree;
  return (root.agents as Tree).flows as Tree;
};

const strings = (node: Tree | string): string[] =>
  typeof node === "string" ? [node] : Object.values(node).flatMap(strings);

const BUTTON_LABELS: Record<string, string[]> = {
  faqMenu: ["hours", "shipping", "returns", "other"],
  booking: ["morning", "afternoon", "evening"],
};

describe("flow builder copy", () => {
  it("keeps Latin letters out of the Arabic strings", () => {
    const latin = strings(flows("ar")).filter((value) =>
      /[A-Za-z]/.test(value.replace(/\{\{[^}]*\}\}/g, "")),
    );
    expect(latin).toEqual([]);
  });

  it("says محادثة, not دردشة", () => {
    expect(strings(flows("ar")).filter((v) => v.includes("دردشة"))).toEqual([]);
  });

  it.each(["en", "ar"])(
    "%s: template buttons fit a WhatsApp reply button",
    (locale) => {
      const templates = flows(locale).templates as Tree;
      const tooLong = Object.entries(BUTTON_LABELS).flatMap(([kind, keys]) =>
        keys
          .map((key) => (templates[kind] as Tree)[key])
          .filter((label) => typeof label !== "string" || label.length > 20),
      );
      expect(tooLong).toEqual([]);
      const trigger = (templates.leadCapture as Tree).trigger;
      expect(typeof trigger === "string" && trigger.length <= 60).toBe(true);
    },
  );
});
