// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OwnerAssistant } from "./owner-assistant";

import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

interface MockResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

type ApiCall = (input: unknown) => Promise<MockResponse>;

const respond = (body: unknown, status = 200): Promise<MockResponse> =>
  Promise.resolve({
    ok: status < 400,
    status,
    json: () => Promise.resolve(body),
  });

const calls = vi.hoisted(() => ({
  chat: vi.fn<ApiCall>(),
  resolve: vi.fn<ApiCall>(),
  patch: vi.fn<ApiCall>(),
  dismiss: vi.fn<ApiCall>(),
}));

vi.mock("~/lib/api/client", () => ({
  api: {
    organizations: {
      ":id": {
        assistant: { chat: { $post: calls.chat } },
        inbox: {
          conversations: {
            ":conversationId": {
              resolve: { $post: calls.resolve },
              $patch: calls.patch,
            },
          },
        },
        agents: {
          ":agentId": {
            inquiries: { ":inquiryId": { dismiss: { $post: calls.dismiss } } },
          },
        },
      },
    },
  },
}));
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: (slug: string) => ({
        inbox: {
          conversation: (id: string) => `/dashboard/${slug}/inbox/${id}`,
        },
      }),
    },
  },
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<(toast: unknown) => void>() },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const ANSWER = {
  reply: [
    { type: "text", text: "Most asked about shipping, e.g. " },
    { type: "conversation", conversationId: "c-1", title: "Late order" },
    { type: "text", text: "." },
  ],
  conversations: [{ id: "c-1", title: "Late order", contactName: "Sara" }],
  proposals: [
    {
      id: "p-1",
      action: "set_priority",
      conversationId: "c-1",
      title: "Late order",
      priority: "high",
      reason: "Waiting three days",
    },
  ],
};

describe("OwnerAssistant (issue #512)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    for (const call of Object.values(calls)) call.mockReset();
    calls.chat.mockImplementation(() => respond(ANSWER));
    calls.patch.mockImplementation(() => respond({ conversation: {} }));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <OwnerAssistant organizationId="org-1" slug="acme" />
        </QueryClientProvider>,
      ),
    );

  const findButton = (label: string) =>
    [...host.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    );
  const button = (label: string) => {
    const found = findButton(label);
    if (!found) throw new Error(`No button "${label}"`);
    return found;
  };

  /** Asks a suggested question and waits for the answer (or the error). */
  const ask = async () => {
    await act(async () =>
      button("home.assistant.suggestions.unanswered").click(),
    );
    await vi.waitFor(() =>
      expect(
        host.querySelector("a") ?? host.querySelector("[role=alert]"),
      ).not.toBeNull(),
    );
  };

  it("asks in the page language and links the answer to its conversations", async () => {
    await render();
    await ask();

    expect(calls.chat).toHaveBeenCalledWith({
      param: { id: "org-1" },
      json: {
        locale: "en",
        messages: [
          { role: "user", content: "home.assistant.suggestions.unanswered" },
        ],
      },
    });
    const links = [...host.querySelectorAll("a")].map((link) => [
      link.getAttribute("href"),
      link.textContent,
    ]);
    expect(links).toEqual([
      ["/dashboard/acme/inbox/c-1", "Late order"],
      ["/dashboard/acme/inbox/c-1", "Sara"],
    ]);
    expect(
      [...host.querySelectorAll("a bdi")].map((el) => el.getAttribute("dir")),
    ).toEqual(["auto", "auto"]);
  });

  it("changes nothing until a suggestion is applied, then uses the inbox API", async () => {
    await render();
    await ask();

    expect(calls.patch).not.toHaveBeenCalled();
    expect(calls.resolve).not.toHaveBeenCalled();
    expect(calls.dismiss).not.toHaveBeenCalled();

    await act(async () => button("home.assistant.apply").click());

    await vi.waitFor(() =>
      expect(findButton("home.assistant.applied")).toBeDefined(),
    );
    expect(calls.patch).toHaveBeenCalledTimes(1);
    expect(calls.patch).toHaveBeenCalledWith({
      param: { id: "org-1", conversationId: "c-1" },
      json: { priority: "high" },
    });
    expect(button("home.assistant.applied").disabled).toBe(true);
  });

  it("shows why a question failed and keeps it to ask again", async () => {
    calls.chat.mockImplementation(() =>
      respond({ code: "abuse.spend_cap_exceeded" }, 429),
    );
    await render();
    await ask();

    expect(host.querySelector("[role=alert]")?.textContent).toBe(
      "home.assistant.error.spendCap",
    );
    expect(host.querySelector("textarea")?.value).toBe(
      "home.assistant.suggestions.unanswered",
    );
  });
});
