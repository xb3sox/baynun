// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { LoadErrorRow } from "./load-error-row";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => `t:${key}` }),
}));

const MODULES = join(__dirname, "../..");

/**
 * Issue #128: load-error titles outside onboarding. Each screen that shows
 * one must also show a fix sentence and a retry: through `LoadErrorRow`, or
 * by passing `loadError.fix` to its own empty state.
 */
const LOAD_ERROR_TITLES = [
  "inbox.listError",
  "inbox.thread.error",
  "inbox.contact.loadError",
  "inbox.labels.loadError",
  "inbox.canned.loadError",
  "inbox.template.loadError",
  "inbox.notifications.loadError",
  "leads.listError",
  "leads.detail.error",
  "appointments.listError",
  "appointments.detailsError",
  "channels.whatsapp.loadError",
  "channels.email.loadError",
  "channels.stuck.loadError",
  "agents.loadError",
  "agents.knowledgeLoadError",
  "agents.analyticsError",
  "agents.inquiriesError",
  "agents.unanswered.error",
  "agents.health.error",
  "agents.deploy.loadError",
  "agents.actions.loadError",
  "agents.actions.secrets.loadError",
  "agents.statsError",
  "agents.appearance.loadError",
  "agents.behaviour.loadError",
];

const FIX_SOURCES = ["<LoadErrorRow", '"loadError.fix"'];

const sources = (dir: string): { path: string; text: string }[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    if (!entry.name.endsWith(".tsx") || entry.name.includes(".test.")) {
      return [];
    }
    return [{ path, text: readFileSync(path, "utf8") }];
  });

describe("LoadErrorRow", () => {
  it("says what failed and what to do, and offers a retry", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <LoadErrorRow
        title="Unable to load leads"
        retryLabel="Retry"
        onRetry={() => undefined}
      />,
    );
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Unable to load leads");
    expect(alert?.textContent).toContain("t:loadError.fix");
    expect(alert?.querySelector("button")?.textContent).toBe("Retry");
  });

  it("shows the API's own reason in place of the default fix", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <LoadErrorRow
        title="Failed to load actions"
        fix="Ask a workspace owner or admin."
        retryLabel="Retry"
        onRetry={() => undefined}
      />,
    );
    expect(host.textContent).toContain("Ask a workspace owner or admin.");
    expect(host.textContent).not.toContain("t:loadError.fix");
  });
});

describe("load errors outside onboarding (#128)", () => {
  const files = sources(MODULES);

  it.each(LOAD_ERROR_TITLES)("%s is shown with the fix sentence", (key) => {
    const users = files.filter(({ text }) => text.includes(`"${key}"`));
    expect(users).not.toEqual([]);
    const withoutFix = users
      .filter(({ text }) => !FIX_SOURCES.some((fix) => text.includes(fix)))
      .map(({ path }) => path.slice(MODULES.length + 1));
    expect(withoutFix).toEqual([]);
  });
});
