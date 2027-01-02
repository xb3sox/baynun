// @vitest-environment jsdom
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PlaygroundView } from "./playground-view";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({ newestIsLive: false, ignoresStop: false }));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({ activeOrganization: { id: "org" } }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: true, isLoading: false }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: readonly string[] }) => ({
    data: queryKey.includes("versions")
      ? { versions: [{ isLive: state.newestIsLive }] }
      : undefined,
  }),
}));
vi.mock("../behaviour/behaviour", () => ({
  agentBehaviourQuery: () => ({ queryKey: ["behaviour"] }),
}));
vi.mock("../flows/flows-api", () => ({
  fetchVersions: vi.fn<() => void>(),
  versionsKey: () => ["versions"],
}));
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => String,
}));
vi.mock("./knowledge-qa-tab", () => ({ KnowledgeQaTab: () => null }));
vi.mock("./agent-health-group", () => ({ AgentHealthGroup: () => null }));
vi.mock("./chat-message", () => ({
  ChatMessage: ({ text }: { text: string }) => <p>{text}</p>,
  ChatReplyAnnouncer: () => null,
  lastReply: () => null,
}));

interface Answer {
  body: Record<string, unknown>;
  /** The response starts: the server names the conversation. */
  open: (conversationId: string) => void;
  write: (text: string) => void;
  finish: () => void;
}

const LIVE_KEY = "baynun:playground:org:agent";
const DRAFT_KEY = `${LIVE_KEY}:draft`;

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

describe("PlaygroundView, live and draft (#1074)", () => {
  let host: HTMLDivElement;
  let root: Root;
  let answers: Answer[];
  let details: { url: string; resolve: () => void }[];

  // The address changes, whoever changed it: a link, back, or by hand.
  const visit = async (searchParams: string) => {
    act(() =>
      root.render(
        <NuqsTestingAdapter searchParams={searchParams} hasMemory>
          <PlaygroundView agentId="agent" suggestions={["Hi"]} variant="page" />
        </NuqsTestingAdapter>,
      ),
    );
    await settle();
  };
  const ask = async () => {
    const chip = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Hi",
    );
    // Only an empty chat offers its first questions.
    expect(chip).toBeDefined();
    act(() => chip?.click());
    await settle();
    return answers.at(-1)!;
  };
  const askAndRead = async (conversationId: string, text: string) => {
    const answer = await ask();
    answer.open(conversationId);
    answer.write(text);
    answer.finish();
    await settle();
    expect(host.textContent).toContain(text);
    return answer;
  };

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    window.sessionStorage.clear();
    state.newestIsLive = false;
    state.ignoresStop = false;
    answers = [];
    details = [];
    vi.stubGlobal(
      "fetch",
      (url: string, init?: { body?: string; signal?: AbortSignal }) => {
        if (!url.endsWith("/chat/stream")) {
          return new Promise<Response>((resolve) => {
            details.push({
              url,
              resolve: () =>
                resolve(
                  Response.json({
                    messages: [
                      { id: "q", senderType: "visitor", content: "Saved?" },
                      {
                        id: "a",
                        senderType: "agent",
                        content: "Saved answer",
                        sources: [
                          {
                            id: "s",
                            citationIndex: 1,
                            quotedContent: "Old passage",
                            similarityScore: 1,
                            sourceName: "Old source",
                            pageNumber: null,
                          },
                        ],
                      },
                    ],
                  }),
                ),
            });
          });
        }
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            if (!state.ignoresStop) reject(new DOMException("", "AbortError"));
          });
          const encoder = new TextEncoder();
          let stream: ReadableStreamDefaultController<Uint8Array>;
          let stopped = false;
          const send = (part: object) => {
            if (stopped) return;
            stream.enqueue(encoder.encode(`data: ${JSON.stringify(part)}\n\n`));
          };
          const body = new ReadableStream<Uint8Array>({
            start: (controller) => {
              stream = controller;
            },
            cancel: () => {
              stopped = true;
            },
          });
          answers.push({
            body: JSON.parse(init?.body ?? "{}") as Record<string, unknown>,
            open: (conversationId) => {
              resolve(
                new Response(body, {
                  headers: { "X-Conversation-Id": conversationId },
                }),
              );
              send({ type: "start" });
              send({ type: "text-start", id: "1" });
            },
            write: (delta) => send({ type: "text-delta", id: "1", delta }),
            finish: () => {
              send({ type: "text-end", id: "1" });
              send({ type: "finish" });
              if (!stopped) stream.close();
            },
          });
        });
      },
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it.each([
    { from: "?draft=true", to: "", draft: undefined },
    { from: "", to: "?draft=true", draft: true },
  ])(
    "starts a new conversation when the address goes from $from to $to",
    async ({ from, to, draft }) => {
      await visit(from);
      await askAndRead("first", "First answer");

      await visit(to);
      expect(host.textContent).not.toContain("First answer");
      const next = await ask();
      expect(next.body.draft).toBe(draft);
      expect(next.body.conversationId).toBeUndefined();

      // Going back does not bring the first conversation back either.
      await visit(from);
      const last = await ask();
      expect(last.body.conversationId).toBeUndefined();
    },
  );

  it("still starts one from the switch", async () => {
    await visit("");
    await askAndRead("live", "Live answer");
    const draftSwitch = host.querySelector<HTMLElement>(
      "#playground-aside-draft",
    );
    act(() => draftSwitch?.click());
    await settle();
    expect(host.textContent).not.toContain("Live answer");
    const next = await ask();
    expect(next.body.draft).toBe(true);
    expect(next.body.conversationId).toBeUndefined();
  });

  it("offers a new chat, and sources, only once there are some", async () => {
    await visit("");
    const isShown = (text: string) => host.textContent.includes(text);
    expect(isShown("agents.dock.newChat")).toBe(false);
    expect(isShown("agents.citationsHeading")).toBe(false);
    await askAndRead("live", "Live answer");
    expect(isShown("agents.dock.newChat")).toBe(true);
    details[0]!.resolve();
    await settle();
    expect(isShown("agents.citationsHeading")).toBe(true);
    expect(isShown("Old passage")).toBe(true);
  });

  it("keeps the draft conversation on a reload", async () => {
    window.sessionStorage.setItem(DRAFT_KEY, "saved");
    await visit("?draft=true");
    expect(details.map((detail) => detail.url)).toEqual([
      "/api/organizations/org/agents/agent/chat/conversations/saved",
    ]);
    details[0]!.resolve();
    await settle();
    expect(host.textContent).toContain("Saved answer");
    expect(window.sessionStorage.getItem(DRAFT_KEY)).toBe("saved");
  });

  it("drops an answer that had not started when the version changed", async () => {
    // The response can be on its way when the request is stopped.
    state.ignoresStop = true;
    await visit("?draft=true");
    const late = await ask();
    await visit("");
    late.open("late");
    late.write("Late answer");
    late.finish();
    await settle();
    expect(host.textContent).not.toContain("Late answer");
    expect(window.sessionStorage).toHaveLength(0);
    const next = await ask();
    expect(next.body.conversationId).toBeUndefined();
  });

  it("drops the rest of an answer that was streaming when the version changed", async () => {
    await visit("?draft=true");
    const late = await ask();
    late.open("late");
    late.write("Half ");
    await settle();
    expect(host.textContent).toContain("Half");
    await visit("");
    late.write("an answer");
    late.finish();
    await settle();
    expect(host.textContent).not.toContain("Half");
    expect(details).toEqual([]);
    const next = await ask();
    expect(next.body.conversationId).toBeUndefined();
  });

  it("drops the sources of an earlier answer that load late", async () => {
    await visit("?draft=true");
    await askAndRead("first", "First answer");
    expect(details).toHaveLength(1);
    await visit("");
    details[0]!.resolve();
    await settle();
    expect(host.textContent).not.toContain("Old passage");
  });

  it.each(["not started", "streaming", "sources loading"])(
    "'New chat' drops an earlier answer: %s",
    async (stage) => {
      await visit("");
      const late = await ask();
      if (stage !== "not started") {
        late.open("late");
        late.write("Half ");
        await settle();
      }
      if (stage === "sources loading") {
        late.finish();
        await settle();
        expect(details).toHaveLength(1);
      }
      const button = [
        ...host.querySelectorAll<HTMLButtonElement>("button"),
      ].find((item) => item.textContent === "agents.dock.newChat");
      expect(button).toBeDefined();
      act(() => button?.click());
      await settle();
      // The next question does not wait for the earlier answer to end.
      const next = await ask();
      expect(answers).toHaveLength(2);
      expect(next.body.conversationId).toBeUndefined();

      if (stage === "not started") late.open("late");
      if (stage !== "sources loading") {
        late.write("an answer");
        late.finish();
      }
      details[0]?.resolve();
      next.open("next");
      next.write("New answer");
      await settle();
      expect(host.textContent).toContain("New answer");
      expect(host.textContent).not.toMatch(/Half|an answer|Old passage/);
      expect(window.sessionStorage.getItem(LIVE_KEY)).toBe("next");
    },
  );

  it("goes on when the draft is published: the same version answers", async () => {
    await visit("?draft=true");
    await askAndRead("first", "First answer");
    state.newestIsLive = true;
    await visit("?draft=true");
    expect(host.querySelector("#playground-aside-draft")).toBeNull();
    expect(host.textContent).toContain("First answer");
    expect(window.sessionStorage.getItem(DRAFT_KEY)).toBe("first");
  });

  it("follows the version and key it is given beside another page", async () => {
    const dock = async (version: "live" | "draft", conversationKey: string) => {
      act(() =>
        root.render(
          // The address belongs to the page, not to the chat beside it.
          <NuqsTestingAdapter searchParams="?draft=true" hasMemory>
            <PlaygroundView
              agentId="agent"
              suggestions={["Hi"]}
              variant="dock"
              version={version}
              conversationKey={conversationKey}
            />
          </NuqsTestingAdapter>,
        ),
      );
      await settle();
    };
    await dock("live", "dock:1");
    const live = await askAndRead("first", "First answer");
    expect(live.body.draft).toBeUndefined();
    expect(window.sessionStorage.getItem("dock:1")).toBe("first");
    expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();

    // A saved change makes a newer version: it gets a conversation of its own.
    await dock("draft", "dock:2");
    expect(host.textContent).not.toContain("First answer");
    const draft = await ask();
    expect(draft.body.draft).toBe(true);
    expect(draft.body.conversationId).toBeUndefined();
  });
});
