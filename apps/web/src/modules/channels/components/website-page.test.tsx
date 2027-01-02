// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { WebsitePage } from "./website-page";

import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

const SEEN = "2026-12-20T10:00:00.000Z";
const activityOf: Record<string, object> = {
  seen: {
    lastConversationAt: null,
    embed: { origin: "https://a.example", lastSeenAt: SEEN },
  },
  // Answered once, and its last address was removed since.
  closed: { lastConversationAt: SEEN, embed: null },
  waiting: { lastConversationAt: null, embed: null },
  draft: { lastConversationAt: SEEN, embed: null },
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url: string) => {
    const id = /agents\/(\w+)\//.exec(url)?.[1] ?? "";
    return Promise.resolve(
      Response.json(
        url.endsWith("/domains")
          ? {
              domains:
                id === "closed" ? [] : [{ id, domain: "shop.example.com" }],
            }
          : activityOf[id],
      ),
    );
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("says for each live agent whether its chat is on a website", async () => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <WebsitePage
          organizationId="org-1"
          organizationSlug="shop"
          agents={[
            { id: "seen", name: "Noura", isLive: true },
            { id: "waiting", name: "Sara", isLive: true },
            { id: "draft", name: "Huda", isLive: false },
            { id: "closed", name: "Reem", isLive: true },
          ]}
          agentsReady
        />
      </QueryClientProvider>,
    ),
  );
  const rows = () =>
    [...host.querySelectorAll("li")].map((li) => li.textContent);
  await vi.waitFor(() =>
    expect(rows()[0]).toContain("channels.website.onSite"),
  );
  expect(rows()[1]).toContain("agents.deploy.notOnSite");
  expect(rows()[3]).toContain("agents.deploy.notOnSite");
  // That row already says why its chat is off.
  expect(rows()[2]).not.toContain("channels.website.onSite");
  expect(rows()[2]).toContain("channels.agentNotLive.website");
});
