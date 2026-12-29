// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";

import { EMAIL_THREAD } from "../lib/state";
import { MessageItem } from "./message-item";

import type { InboxMessage } from "../lib/types";

// The components' API and auth clients read the app env; render needs neither.
vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("~/lib/auth/client", () => ({ authClient: {} }));

const state = vi.hoisted((): { t?: unknown; language: string } => ({
  language: "en",
}));

vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: state.t, i18n: { language: state.language } }),
}));

const COPY = {
  en: {
    queued: "Queued for delivery",
    sending: "Sending email…",
    sent: "Emailed to huda@example.com",
    failed: "Not delivered",
    refused: "the mail server refused this email",
    retry: "Retry",
  },
  ar: {
    queued: "في قائمة الإرسال",
    sending: "جارٍ إرسال البريد…",
    sent: "أُرسل إلى huda@example.com",
    failed: "لم تصل",
    refused: "رفض خادم البريد هذه الرسالة",
    retry: "إعادة المحاولة",
  },
} as const;

const email = (emailState: string) => ({
  email: { state: emailState, to: "huda@example.com" },
});

describe.each(["en", "ar"] as const)("a staff email reply (%s)", (locale) => {
  const copy = COPY[locale];
  const show = async (
    deliveryStatus: InboxMessage["deliveryStatus"],
    metadata: InboxMessage["metadata"],
  ) => {
    const { t } = await getTranslation({ locale, ns: "dashboard" });
    state.t = t;
    state.language = locale;
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <MessageItem
        message={{
          id: "reply-1",
          conversationId: "conv-1",
          senderType: "human",
          senderRef: "user-1",
          content: "Yes, on Friday.",
          deliveryStatus,
          providerMessageId: null,
          metadata,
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
        }}
        organizationId="org-1"
        channel="email"
        currentUserId="user-1"
        assigneeId={null}
        assigneeName={null}
        delivery={EMAIL_THREAD}
        onRetry={() => undefined}
        onApprove={async () => undefined}
      />,
    );
    return host;
  };
  it("says queued, sending or sent, and never offers draft approval", async () => {
    const queued = await show("pending", email("draft"));
    expect(queued.textContent).toContain(copy.queued);
    expect(queued.querySelector("button")).toBeNull();
    const sending = await show("pending", email("sending"));
    expect(sending.textContent).toContain(copy.sending);
    expect(sending.textContent).not.toContain(copy.queued);
    const sent = await show("sent", email("sent"));
    expect(sent.textContent).toContain(copy.sent);
  });

  it("explains a failed send and offers a retry", async () => {
    const host = await show("failed", {
      ...email("draft"),
      deliveryError: { code: "refused" },
    });
    expect(host.textContent).toContain(copy.failed);
    expect(host.querySelector('[role="note"]')?.textContent).toContain(
      copy.refused,
    );
    expect(host.querySelector("button")?.textContent).toContain(copy.retry);
  });

  it("leaves an appointment notice's email to its own retries", async () => {
    const host = await show("failed", { appointmentNotice: { key: "k" } });
    expect(host.textContent).toContain(copy.failed);
    expect(host.querySelector("button")).toBeNull();
  });
});
