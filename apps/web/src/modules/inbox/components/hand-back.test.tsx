// @vitest-environment jsdom
/**
 * Issue #1254: "Give back to agent" asks first while the customer's last
 * message is open, and the hand-back says so when it still is afterwards.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";
import { toast } from "@workspace/ui-web/toast";

import { useConversationActions } from "../lib/use-conversation-actions";
import { ThreadHeader } from "./thread-header";

import type { ConversationDetail } from "../lib/types";
import type { Root } from "react-dom/client";

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => "/",
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<(toast: Record<string, unknown>) => void>() },
}));
const state = vi.hoisted((): { t?: unknown; language: string } => ({
  language: "en",
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: state.t, i18n: { language: state.language } }),
}));

const ORG = "org-1";
const fetchMock = vi.fn<typeof fetch>();
const onReply = vi.fn<() => boolean>();

const conversation = (lastMessageUnanswered: boolean): ConversationDetail => ({
  id: "conv-1",
  agentId: "agent-1",
  agentName: "Agent",
  channel: "whatsapp",
  status: "human_handling",
  handlingMode: "human",
  priority: "normal",
  pinned: false,
  pinnedAt: null,
  csatRating: null,
  ownerRating: null,
  unreadCount: 0,
  unreadAlertId: null,
  title: null,
  escalationReason: null,
  lastMessageAt: "2026-12-30T09:00:00.000Z",
  createdAt: "2026-12-30T09:00:00.000Z",
  waitingSince: null,
  contact: null,
  assignee: null,
  team: null,
  parentConversationId: null,
  mergedIntoId: null,
  customStatus: null,
  lastMessage: { content: "How much?", senderType: "visitor" },
  labels: [],
  sla: null,
  leadId: null,
  leadPhone: null,
  openAppointmentIds: [],
  children: [],
  mergedFrom: [],
  procedure: null,
  lastMessageUnanswered,
  whatsapp: null,
  meta: null,
});

/** The header with the real hand-back request, as the thread wires it. */
function Header({ open }: { open: boolean }) {
  const { action } = useConversationActions({
    organizationId: ORG,
    conversationId: "conv-1",
  });
  return (
    <ThreadHeader
      organizationId={ORG}
      canManage={false}
      conversation={conversation(open)}
      currentUserId="user-1"
      backHref="/inbox"
      busy={action.isPending}
      titleRef={null}
      panelOpen={false}
      onTogglePanel={() => undefined}
      onOpenSheet={() => undefined}
      onAction={(name) =>
        action.mutate({
          organizationId: ORG,
          conversationId: "conv-1",
          action: name,
        })
      }
      onAssignMe={() => undefined}
      onReply={onReply}
    />
  );
}

const COPY = {
  en: {
    giveBack: "Give back to agent",
    warning: "The customer's last message has no reply yet.",
    reply: "Reply first",
    confirm: "Give back anyway",
    stillOpen: "The customer's last message still has no reply.",
  },
  ar: {
    giveBack: "إعادتها للوكيل",
    warning: "آخر رسالة من العميل ما زالت دون رد.",
    reply: "الرد أولًا",
    confirm: "إعادتها دون رد",
    stillOpen: "آخر رسالة من العميل ما زالت دون رد.",
  },
} as const;

const dialog = () => document.body.querySelector("[role='dialog']");
const click = async (label: string) => {
  const button = [...document.body.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(label),
  );
  if (!button) throw new Error(`No button "${label}"`);
  await act(async () => button.click());
};
const handBacks = () =>
  fetchMock.mock.calls.filter(([input]) =>
    (input instanceof Request ? input.url : String(input)).endsWith(
      "/inbox/conversations/conv-1/resume-ai",
    ),
  ).length;

describe.each(["en", "ar"] as const)("giving a chat back (%s)", (locale) => {
  const copy = COPY[locale];
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.t = (await getTranslation({ locale, ns: "dashboard" })).t;
    state.language = locale;
    vi.mocked(toast.add).mockReset();
    onReply.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  /** `open` on screen, and what the server says after the hand-back. */
  const render = async (open: boolean, openAfter = open) => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(Response.json({ conversation: conversation(openAfter) })),
    );
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Header open={open} />
        </QueryClientProvider>,
      ),
    );
  };

  it("warns first, and lets the teammate reply instead", async () => {
    await render(true);
    await click(copy.giveBack);
    expect(dialog()?.textContent).toContain(copy.warning);

    await click(copy.reply);
    await vi.waitFor(() => expect(onReply).toHaveBeenCalledTimes(1));
    expect(dialog()).toBeNull();
    expect(handBacks()).toBe(0);
  });

  it("gives it back anyway once confirmed, and says it is still open", async () => {
    await render(true);
    await click(copy.giveBack);
    expect(handBacks()).toBe(0);

    await click(copy.confirm);
    await vi.waitFor(() => expect(toast.add).toHaveBeenCalledTimes(1));
    expect(handBacks()).toBe(1);
    expect(onReply).not.toHaveBeenCalled();
    expect(toast.add).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        description: expect.stringContaining(copy.stillOpen) as string,
      }),
    );
  });

  it("warns afterwards when the customer wrote just before the click", async () => {
    await render(false, true);
    await click(copy.giveBack);
    await vi.waitFor(() =>
      expect(toast.add).toHaveBeenCalledWith(
        expect.objectContaining({ type: "warning" }),
      ),
    );
  });

  it("gives an answered chat back at once", async () => {
    await render(false);
    await click(copy.giveBack);
    await vi.waitFor(() =>
      expect(toast.add).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success" }),
      ),
    );
    expect(dialog()).toBeNull();
    expect(handBacks()).toBe(1);
  });
});
