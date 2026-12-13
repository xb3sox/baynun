import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue #128: the onboarding copy. Home's setup checklist has five steps plus
 * WhatsApp as an optional one, and every error the new-agent flow and Home
 * show says what happened and what to do next (two sentences at least), in
 * both languages. Load errors on the other screens show their title, the
 * shared fix sentence (`loadError.fix`) and a retry button.
 */

type Tree = { [key: string]: string | Tree };

const LOCALES = ["en", "ar"] as const;

const dashboard = (locale: string): Tree =>
  JSON.parse(
    readFileSync(join(__dirname, locale, "dashboard.json"), "utf8"),
  ) as Tree;

const at = (tree: Tree, path: string): Tree | string => {
  let node: Tree | string = tree;
  for (const key of path.split(".")) {
    if (typeof node === "string" || !(key in node)) {
      throw new Error(`missing ${path}`);
    }
    node = node[key]!;
  }
  return node;
};

const strings = (node: Tree | string): string[] =>
  typeof node === "string" ? [node] : Object.values(node).flatMap(strings);

/** Sentences end with . ! ? or the Arabic ؟ (placeholders do not count). */
const sentences = (value: string) =>
  value
    .replace(/\{\{[^}]*\}\}/g, "x")
    .split(/[.!?؟](?:\s|$)/)
    .filter((part) => part.trim()).length;

const ERROR_GROUPS = [
  "agents.create.errors",
  "agents.sources.reason",
  "home.error.description",
  "analytics.error.description",
  "loadError",
];

/** Load-error titles outside onboarding, each with its retry label. */
const LOAD_ERRORS: Record<string, string> = {
  "inbox.listError": "inbox.retry",
  "inbox.thread.error": "inbox.retry",
  "inbox.contact.loadError": "inbox.retry",
  "inbox.labels.loadError": "inbox.retry",
  "inbox.canned.loadError": "inbox.retry",
  "inbox.template.loadError": "inbox.retry",
  "inbox.notifications.loadError": "inbox.notifications.retry",
  "leads.listError": "records.retry",
  "leads.detail.error": "records.retry",
  "appointments.listError": "records.retry",
  "appointments.detailsError": "records.retry",
  "channels.whatsapp.loadError": "channels.retry",
  "channels.email.loadError": "channels.retry",
  "channels.stuck.loadError": "channels.retry",
  "agents.loadError": "agents.retry",
  "agents.knowledgeLoadError": "agents.retry",
  "agents.analyticsError": "agents.retry",
  "agents.inquiriesError": "agents.retry",
  "agents.unanswered.error": "agents.retry",
  "agents.health.error": "agents.retry",
  "agents.deploy.loadError": "agents.retry",
  "agents.actions.loadError": "agents.retry",
  "agents.actions.secrets.loadError": "agents.retry",
  "agents.statsError": "agents.retry",
  "agents.appearance.loadError": "agents.retry",
  "agents.behaviour.loadError": "agents.retry",
  "agents.evals.loadError": "agents.retry",
};

describe("onboarding copy (#128)", () => {
  it.each(LOCALES)("%s: five setup steps, then WhatsApp", (locale) => {
    const setup = at(dashboard(locale), "home.setup") as Tree;
    const steps = [
      "create",
      "knowledge",
      "preview",
      "live",
      "conversation",
      "whatsapp",
    ];
    expect(
      steps.filter((step) => typeof at(setup, `${step}.title`) !== "string"),
    ).toEqual([]);
    expect(setup.optional).toEqual(expect.any(String));
  });

  it("keeps Latin letters out of the Arabic setup steps and load errors", () => {
    const tree = dashboard("ar");
    const latin = [
      ...strings(at(tree, "home.setup")),
      ...strings(at(tree, "loadError")),
      ...Object.entries(LOAD_ERRORS).flatMap(([title, retry]) => [
        ...strings(at(tree, title)),
        ...strings(at(tree, retry)),
      ]),
    ].filter((value) => /[A-Za-z]/.test(value.replace(/\{\{[^}]*\}\}/g, "")));
    expect(latin).toEqual([]);
  });

  it.each(LOCALES)(
    "%s: every onboarding error says what to do next",
    (locale) => {
      const tree = dashboard(locale);
      const short = ERROR_GROUPS.flatMap((group) =>
        strings(at(tree, group)).filter((value) => sentences(value) < 2),
      );
      expect(short).toEqual([]);
    },
  );

  it.each(LOCALES)(
    "%s: every load error has a title, the fix and a retry",
    (locale) => {
      const tree = dashboard(locale);
      const fix = at(tree, "loadError.fix");
      expect(typeof fix === "string" && sentences(fix)).toBeGreaterThanOrEqual(
        2,
      );
      const missing = Object.entries(LOAD_ERRORS).flatMap(([title, retry]) =>
        [title, retry].filter((key) => {
          try {
            const value = at(tree, key);
            return typeof value !== "string" || !value.trim();
          } catch {
            return true;
          }
        }),
      );
      expect(missing).toEqual([]);
    },
  );
});
