// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveStep } from "./live-step";

import type { FlowAgentQuery } from "./use-flow-agent";
import type { ComponentProps, ReactNode } from "react";
import type { Root } from "react-dom/client";

const permission = vi.hoisted(() => ({ allowed: true }));

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ ...permission, isLoading: false }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, className, children }: ComponentProps<"a">) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => () => "error",
}));
vi.mock("../components/whatsapp-hint", () => ({ WhatsAppHint: () => null }));
vi.mock("./website-channel", () => ({
  WebsiteChannel: (): ReactNode => null,
}));

const NOTHING = "setup.try.nothing";

describe("LiveStep", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onAddKnowledge = vi.fn<() => void>();

  const show = (isPublished: boolean, hasNothingToAnswer = false) => {
    const agentQuery = {
      data: {
        agent: {
          id: "agent-1",
          name: "Noura",
          slug: "noura",
          status: "active",
          currentReleaseId: isPublished ? "release-1" : null,
          suggestedPrompts: null,
        },
        latestVersion: {
          id: "version-1",
          versionNumber: 1,
          systemPrompt: "You are the customer service agent.",
        },
        publishedVersionNumber: isPublished ? 1 : null,
      },
      isPending: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch: () => Promise.resolve(),
    } as unknown as FlowAgentQuery;
    return act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <LiveStep
            headingRef={createRef()}
            orgId="org-1"
            workspaceSlug="shop"
            businessName="Shop"
            site={null}
            agentQuery={agentQuery}
            hasNothingToAnswer={hasNothingToAnswer}
            homeHref="/home"
            deployHref="/deploy"
            channelsHref="/channels"
            onAddKnowledge={onAddKnowledge}
            onPublished={() => Promise.resolve()}
            onBack={() => undefined}
          />
        </QueryClientProvider>,
      ),
    );
  };
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(name),
    );
  /** The buttons and links that are filled. */
  const filled = () =>
    [...host.querySelectorAll("a, button")]
      .filter((element) => element.classList.contains("bg-primary"))
      .map((element) => element.textContent);

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    permission.allowed = true;
    onAddKnowledge.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("says an agent has nothing to answer from, and still publishes it", async () => {
    await show(false, true);
    expect(host.textContent).toContain(NOTHING);
    expect(button("agents.create.live.publish")?.disabled).toBe(false);
    await act(async () => button("setup.try.add")?.click());
    expect(onAddKnowledge).toHaveBeenCalledOnce();
  });

  it("says nothing of it for an agent that has something, or is live", async () => {
    await show(false);
    expect(host.textContent).not.toContain(NOTHING);
    await show(true, true);
    expect(host.textContent).not.toContain(NOTHING);
  });

  it("keeps the instructions closed until somebody opens them", async () => {
    await show(false);
    const row = button("setup.live.what");
    expect(row?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => row?.click());
    expect(row?.getAttribute("aria-expanded")).toBe("true");
  });

  it("fills one button: publish, then copy the chat link", async () => {
    await show(false);
    expect(filled()).toEqual(["agents.create.live.publish"]);
    await show(true);
    expect(filled()).toEqual(["agents.deploy.copy"]);
  });

  it("leaves Home filled for whoever cannot publish", async () => {
    permission.allowed = false;
    await show(false);
    expect(filled()).toEqual(["setup.live.home"]);
  });
});
