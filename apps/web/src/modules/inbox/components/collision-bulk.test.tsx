// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";

import { BulkBar } from "./bulk-bar";
import { CollisionNotice } from "./collision-notice";
import { MessageItem } from "./message-item";
import { PresenceLine, RowPresenceIcon } from "./presence-indicator";

import type { InboxMessage } from "../lib/types";

// The components' API and auth clients read the app env; render needs neither.
vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("~/lib/auth/client", () => ({ authClient: {} }));

/**
 * Issue #517: the presence line, the reply collision notice and the bulk
 * bar, rendered with the real English and Arabic copy.
 */

const state = vi.hoisted((): { t?: unknown; language: string } => ({
  language: "en",
}));

vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: state.t, i18n: { language: state.language } }),
}));

const NAMES = {
  en: { sara: "Sara", ali: "Ali", omar: "Omar" },
  ar: { sara: "سارة", ali: "علي", omar: "عمر" },
} as const;

async function render(locale: "en" | "ar", node: React.ReactNode) {
  const { t } = await getTranslation({ locale, ns: ["dashboard", "common"] });
  state.t = t;
  state.language = locale;
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      {node}
    </QueryClientProvider>,
  );
  return host;
}

const noop = () => undefined;

/** An AI email reply still awaiting staff approval. */
const emailDraft: InboxMessage = {
  id: "draft-1",
  conversationId: "conv-1",
  senderType: "agent",
  senderRef: null,
  content: "We open at 9.",
  deliveryStatus: "pending",
  providerMessageId: null,
  metadata: { email: { state: "draft", to: "huda@example.com" } },
  isRefusal: false,
  promptTokens: 0,
  completionTokens: 0,
  latencyMs: null,
  deliveryAttempts: 0,
  nextAttemptAt: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  sources: [],
  attachments: [],
  translation: null,
};

describe.each(["en", "ar"] as const)(
  "inbox collision and bulk UI (%s)",
  (locale) => {
    const names = NAMES[locale];

    it("says who else types and views in the thread", async () => {
      const host = await render(
        locale,
        <PresenceLine
          presence={{ typing: [names.sara], viewing: [names.ali, names.omar] }}
        />,
      );
      const status = host.querySelector('[role="status"]');
      const text = status?.textContent ?? "";
      expect(text).toContain(names.sara);
      expect(text).toContain(locale === "en" ? "Ali and Omar" : "علي وعمر");
      expect(text).toMatch(locale === "en" ? /Typing a reply/ : /يكتب ردًا/);
      if (locale === "ar") expect(text).not.toMatch(/[A-Za-z]/);
    });

    it("keeps an empty status region, and no row hint, when nobody else is there", async () => {
      const nobody = { typing: [], viewing: [] };
      const host = await render(locale, <PresenceLine presence={nobody} />);
      expect(host.querySelector('[role="status"]')?.textContent).toBe("");
      const row = await render(locale, <RowPresenceIcon presence={nobody} />);
      expect(row.innerHTML).toBe("");
    });

    it("names the typist on a list row for sighted and screen reader users", async () => {
      const host = await render(
        locale,
        <RowPresenceIcon presence={{ typing: [names.sara], viewing: [] }} />,
      );
      const hint = host.querySelector("[title]");
      expect(hint?.getAttribute("title")).toContain(names.sara);
      expect(host.querySelector(".sr-only")?.textContent).toBe(
        hint?.getAttribute("title"),
      );
    });

    it("asks before sending over someone else's reply", async () => {
      const host = await render(
        locale,
        <CollisionNotice busy={false} onSendAnyway={noop} onReview={noop} />,
      );
      const alert = host.querySelector('[role="alert"]');
      expect(alert?.textContent).toMatch(
        locale === "en"
          ? /A teammate already replied/
          : /ردّ أحد أعضاء الفريق قبلك/,
      );
      const buttons = [...host.querySelectorAll("button")].map(
        (b) => b.textContent,
      );
      expect(buttons).toEqual(
        locale === "en"
          ? ["Review the reply", "Send anyway"]
          : ["مراجعة الرد", "إرسال على أي حال"],
      );
      if (locale === "ar") expect(alert?.textContent).not.toMatch(/[A-Za-z]/);
    });

    it("holds an email draft approval over someone else's reply", async () => {
      const draft = (collision: boolean) =>
        render(
          locale,
          <MessageItem
            message={emailDraft}
            organizationId="org"
            channel="email"
            currentUserId="me"
            assigneeId={null}
            assigneeName={null}
            onApprove={async () => undefined}
            collision={collision}
            onReviewCollision={noop}
          />,
        );
      const held = (await draft(true)).querySelector('[role="alert"]');
      expect(held?.textContent).toMatch(
        locale === "en"
          ? /A teammate already replied/
          : /ردّ أحد أعضاء الفريق قبلك/,
      );
      expect((await draft(false)).querySelector('[role="alert"]')).toBeNull();
    });

    it("says why the agent asked for a person, or only that it did", async () => {
      const line = async (reason: "user_request" | null) =>
        (
          await render(
            locale,
            <MessageItem
              message={{
                ...emailDraft,
                senderType: "system",
                content:
                  "Handoff requested: waiting for a teammate. AI replies paused.",
                deliveryStatus: "sent",
                metadata: null,
              }}
              organizationId="org"
              channel="widget"
              currentUserId="me"
              assigneeId={null}
              assigneeName={null}
              handoverReason={reason}
            />,
          )
        ).textContent;
      expect(await line("user_request")).toMatch(
        locale === "en" ? /asked for a person/ : /طلب العميل/,
      );
      const plain = await line(null);
      expect(plain).not.toBe(await line("user_request"));
      if (locale === "ar") expect(plain).not.toMatch(/[A-Za-z]/);
    });

    it.each([
      ["open", { en: "Resolve", ar: "إغلاق" }],
      ["closed", { en: "Reopen", ar: "إعادة الفتح" }],
    ] as const)("counts the selection in the %s view", async (view, action) => {
      const host = await render(
        locale,
        <BulkBar
          organizationId="org"
          currentUserId="me"
          view={view}
          selectedIds={["a", "b"]}
          selection="some"
          onToggleAll={noop}
          onDone={noop}
          onCancel={noop}
        />,
      );
      const bar = host.querySelector('[role="toolbar"]');
      expect(bar?.getAttribute("aria-label")).toBe(
        locale === "en"
          ? "Actions for the selected conversations"
          : "إجراءات المحادثات المحددة",
      );
      expect(bar?.textContent).toContain(
        locale === "en" ? "Selected: 2" : "المحدد: 2",
      );
      const buttons = [...host.querySelectorAll("button:not([role])")];
      expect(buttons.map((b) => b.textContent)).toEqual(
        locale === "en"
          ? ["Cancel", "Assign", action.en]
          : ["إلغاء", "إسناد", action.ar],
      );
      expect(buttons.every((b) => !b.hasAttribute("disabled"))).toBe(true);
      if (locale === "ar") expect(bar?.textContent).not.toMatch(/[A-Za-z]/);
    });

    it("disables bulk actions with nothing selected or too much", async () => {
      const none = await render(
        locale,
        <BulkBar
          organizationId="org"
          currentUserId="me"
          view="open"
          selectedIds={[]}
          selection="none"
          onToggleAll={noop}
          onDone={noop}
          onCancel={noop}
        />,
      );
      const resolve = [...none.querySelectorAll("button")].find((b) =>
        ["Resolve", "إغلاق"].includes(b.textContent ?? ""),
      );
      expect(resolve?.hasAttribute("disabled")).toBe(true);

      const tooMany = await render(
        locale,
        <BulkBar
          organizationId="org"
          currentUserId="me"
          view="open"
          selectedIds={Array.from({ length: 51 }, (_, i) => `c${i}`)}
          selection="all"
          onToggleAll={noop}
          onDone={noop}
          onCancel={noop}
        />,
      );
      expect(tooMany.querySelector('[role="alert"]')?.textContent).toContain(
        "50",
      );
    });
  },
);
