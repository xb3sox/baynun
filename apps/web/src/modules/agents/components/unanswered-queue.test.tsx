// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemberRole } from "@workspace/auth";
import { getTranslation } from "@workspace/i18n/server";

import { createQueryClient } from "~/lib/query/utils";

import { AgentWorkspaceContext } from "../hooks/use-agent-workspace";
import { UnansweredQueue } from "./unanswered-queue";

import type { Inquiry } from "../lib/inquiries";
import type { Root } from "react-dom/client";

/** Unanswered questions (#90): real English copy, a fake server. */

const state = vi.hoisted((): { t?: unknown; role: string } => ({ role: "" }));
interface Toast {
  title: string;
  type: string;
  actionProps?: { children: string; onClick: () => void };
}
const toast = vi.hoisted(() => vi.fn<(toast: Toast) => void>());

// Opening sheets and menus in jsdom runs past the defaults on a busy runner.
vi.setConfig({ testTimeout: 20_000 });

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/en/dashboard/acme/agents/agent-1/knowledge/unanswered",
  useParams: () => ({ locale: "en" }),
  useRouter: () => ({ push: () => undefined }),
}));
vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: state.t, i18n: { language: "en" } }),
}));
vi.mock("~/lib/auth/client", async () => {
  const { roles } = await import("@workspace/auth");
  return {
    authClient: {
      useSession: () => ({ data: null }),
      organization: {
        checkRolePermission: ({
          permissions,
          role,
        }: {
          permissions: Record<string, string[]>;
          role: keyof typeof roles;
        }) => roles[role].authorize(permissions).success,
      },
    },
  };
});
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
    activeMember: { role: state.role },
    isMemberLoading: false,
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: toast } }));

const API = "/api/organizations/org-1/agents/agent-1/inquiries";
const question = (
  id: string,
  sampleQuestion: string,
  occurrenceCount: number,
): Inquiry => ({
  id,
  sampleQuestion,
  occurrenceCount,
  lastSeenAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
});
const ABHA = question("abha", "Do you deliver to Abha?", 7);
const PARKING = question("parking", "Is there parking?", 2);
const GIFT = question("gift", "Do you wrap gifts?", 1);

let root: Root;
let host: HTMLDivElement;
/** What the server holds and heard. */
let open: Inquiry[];
let posts: { path: string; body: unknown }[];
let isDown: boolean;
const openTest = vi.fn<() => void>();

beforeEach(async () => {
  const { t } = await getTranslation({
    locale: "en",
    ns: ["dashboard", "common"],
  });
  state.t = t;
  toast.mockReset();
  openTest.mockReset();
  posts = [];
  isDown = false;
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({
        path,
        body: init.body ? await new Response(init.body).json() : undefined,
      });
    }
    if (isDown) return Response.json({ code: "x" }, { status: 500 });
    open = open.filter(({ id }) => !path.includes(`/${id}/`));
    return Response.json({ inquiries: open });
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** Lets the requests and popups settle until the check holds. */
const until = (check: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      check();
    },
    { timeout: 10_000 },
  );

const show = async (
  questions: Inquiry[],
  {
    role = MemberRole.ADMIN,
    publishWaiting = false,
  }: { role?: string; publishWaiting?: boolean } = {},
) => {
  open = questions;
  state.role = role;
  // The app's own client: what fails is said once, not in a toast as well.
  const client = createQueryClient();
  client.setQueryDefaults([], { retry: false });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <AgentWorkspaceContext
          value={{
            detail: undefined,
            liveVersion: null,
            newestVersion: null,
            hasDraft: publishWaiting,
            publishWaiting,
            openTest,
          }}
        >
          <UnansweredQueue agentId="agent-1" />
        </AgentWorkspaceContext>
      </QueryClientProvider>,
    ),
  );
  await until(() => expect(host.querySelector("[aria-busy=true]")).toBeNull());
};

const rows = () => [...host.querySelectorAll("li")];
/** The questions that are open, by their first words. */
const opened = () =>
  [...host.querySelectorAll('[aria-expanded="true"]')].map(
    (item) => item.querySelector("bdi")?.textContent,
  );
const dialog = () => document.querySelector('[role="dialog"]');
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find(
    (item) => item.textContent === name,
  );
const press = (name: string, within: ParentNode = document) =>
  act(async () => {
    const target = button(name, within);
    if (!target) throw new Error(`Nothing called "${name}" to press`);
    target.click();
  });
const openQuestion = ({ sampleQuestion }: Inquiry) =>
  act(async () =>
    rows()
      .find((item) => item.textContent?.includes(sampleQuestion))
      ?.querySelector("button")
      ?.click(),
  );
const box = () => host.querySelector("textarea");
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(box(), text);
    box()?.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("the list", () => {
  it("has the most asked first and open, without taking the focus", async () => {
    await show([PARKING, GIFT, ABHA]);
    expect(
      rows().map((item) => item.querySelector("bdi")?.textContent),
    ).toEqual(
      [ABHA, PARKING, GIFT].map(({ sampleQuestion }) => sampleQuestion),
    );
    expect(rows()[0]?.textContent).toContain("Asked 7 times · 2 hours ago");
    expect(rows()[2]?.textContent).toContain("Asked 1 time · 2 hours ago");
    expect(opened()).toEqual([ABHA.sampleQuestion]);
    expect(host.querySelectorAll("textarea")).toHaveLength(1);
    expect(document.activeElement).toBe(document.body);
  });

  it("shows 20 questions at a time", async () => {
    await show(
      Array.from({ length: 45 }, (_, i) =>
        question(`q${i}`, `Q ${i}?`, 50 - i),
      ),
    );
    expect(rows()).toHaveLength(20);
    await press("Load more");
    expect(rows()).toHaveLength(40);
    await press("Load more");
    expect(rows()).toHaveLength(45);
    expect(button("Load more")).toBeUndefined();
  });

  it.each([MemberRole.OWNER, MemberRole.MEMBER])(
    "leads to the conversation where it was asked last (%s)",
    async (role) => {
      await show([{ ...ABHA, lastConversationId: "conv-1" }, PARKING], {
        role,
      });
      if (role === MemberRole.OWNER) await openQuestion(PARKING);
      // An erased conversation has no link.
      expect(rows()[1]?.querySelector("a")).toBeNull();
      if (role === MemberRole.OWNER) await openQuestion(ABHA);
      const link = rows()[0]?.querySelector("a");
      expect(link?.textContent).toBe("Open conversation");
      expect(link?.getAttribute("href")).toBe(
        "/en/dashboard/acme/inbox/conv-1",
      );
    },
  );

  it("offers the test chat when nothing waits", async () => {
    await show([]);
    expect(host.textContent).toContain("No unanswered questions");
    await press("Open test chat");
    expect(openTest).toHaveBeenCalledOnce();
  });

  it("says when it did not load, and tries again", async () => {
    isDown = true;
    await show([ABHA]);
    expect(host.textContent).toContain("Couldn't load the questions");
    isDown = false;
    await press("Try again");
    await until(() => expect(rows()).toHaveLength(1));
  });

  it("shows a member the questions, and whom to ask", async () => {
    await show([ABHA, PARKING], { role: MemberRole.MEMBER });
    expect(rows()).toHaveLength(2);
    expect(host.textContent).toContain("Ask an admin to answer these.");
    expect(box()).toBeNull();
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });
});

describe("answering", () => {
  it("saves the answer, then opens the next question and focuses it", async () => {
    await show([ABHA, PARKING]);
    await type("  Yes, in three days.  ");
    await press("Save answer");
    await until(() => expect(rows()).toHaveLength(1));
    expect(posts).toEqual([
      {
        path: `${API}/abha/resolve-qa`,
        body: { answer: "Yes, in three days." },
      },
    ]);
    expect(opened()).toEqual([PARKING.sampleQuestion]);
    await until(() =>
      expect(document.activeElement?.textContent).toContain(
        PARKING.sampleQuestion,
      ),
    );
    expect(box()?.value).toBe("");

    // The next thing to know is how the agent answers now.
    const [said] = toast.mock.calls[0] ?? [];
    expect(said).toMatchObject({
      title: "Answer saved",
      type: "success",
      actionProps: { children: "Test it" },
    });
    said?.actionProps?.onClick();
    expect(openTest).toHaveBeenCalledOnce();
  });

  it("moves to the one before after the last, then to the empty page", async () => {
    await show([ABHA, PARKING]);
    await openQuestion(PARKING);
    await type("Yes.");
    await press("Save answer");
    await until(() => expect(opened()).toEqual([ABHA.sampleQuestion]));
    await type("Yes.");
    await press("Save answer");
    await until(() =>
      expect(document.activeElement).toBe(button("Open test chat")),
    );
  });

  it("asks for an answer instead of a button that does nothing", async () => {
    await show([ABHA]);
    expect(button("Save answer")?.disabled).toBe(false);
    await type("   ");
    await press("Save answer");
    expect(posts).toEqual([]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Write an answer first.",
    );
    expect(document.activeElement).toBe(box());
    expect(box()?.getAttribute("aria-invalid")).toBe("true");
    await type("Yes.");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("saves with Ctrl+Enter, never with Enter alone", async () => {
    await show([ABHA]);
    await type("Yes.");
    const enter = (ctrlKey: boolean) =>
      act(async () => {
        box()?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ctrlKey,
            bubbles: true,
          }),
        );
      });
    await enter(false);
    expect(posts).toEqual([]);
    await enter(true);
    await until(() => expect(posts).toHaveLength(1));
  });

  it("keeps the answer, and says so, when it was not saved", async () => {
    await show([ABHA]);
    await type("Yes.");
    isDown = true;
    await press("Save answer");
    await until(() =>
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(
        "The answer was not saved. Try again.",
      ),
    );
    expect(box()?.value).toBe("Yes.");
    expect(toast).not.toHaveBeenCalled();
  });

  it("keeps a half-written answer while another question is open", async () => {
    await show([ABHA, PARKING]);
    await type("In thr");
    await openQuestion(PARKING);
    await until(() => expect(opened()).toEqual([PARKING.sampleQuestion]));
    await openQuestion(ABHA);
    await until(() => expect(opened()).toEqual([ABHA.sampleQuestion]));
    expect(box()?.value).toBe("In thr");
  });

  it("has one filled button, unless changes wait to be published", async () => {
    const filled = () =>
      [...host.querySelectorAll("button")]
        .filter((item) => item.className.includes("bg-primary "))
        .map((item) => item.textContent);
    await show([ABHA, PARKING]);
    expect(filled()).toEqual(["Save answer"]);
    await act(async () => root.unmount());

    root = createRoot(host);
    await show([ABHA, PARKING], { publishWaiting: true });
    expect(button("Save answer")).toBeDefined();
    expect(filled()).toEqual([]);
  });
});

describe("ignoring", () => {
  it("asks first, with the question in it", async () => {
    await show([ABHA, PARKING]);
    await press("Ignore");
    await until(() =>
      expect(dialog()?.textContent).toContain("Ignore this question?"),
    );
    expect(dialog()?.textContent).toContain(ABHA.sampleQuestion);
    expect(posts).toEqual([]);
    await press("Ignore", dialog()!);
    await until(() => expect(dialog()).toBeNull());
    expect(posts).toEqual([{ path: `${API}/abha/dismiss`, body: undefined }]);
    expect(opened()).toEqual([PARKING.sampleQuestion]);
    await until(() =>
      expect(document.activeElement?.textContent).toContain(
        PARKING.sampleQuestion,
      ),
    );
    expect(toast).toHaveBeenCalledExactlyOnceWith({
      title: "Question ignored",
      type: "success",
    });
  });

  it("keeps the question, and says so, when that did not work", async () => {
    await show([ABHA]);
    await press("Ignore");
    await until(() => expect(dialog()).not.toBeNull());
    isDown = true;
    await press("Ignore", dialog()!);
    await until(() =>
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
        "The question was not ignored. Try again.",
      ),
    );
    expect(rows()).toHaveLength(1);
    expect(toast).not.toHaveBeenCalled();
  });
});
