import { describe, expect, it } from "vitest";

import { getTranslation } from "@workspace/i18n/server";

import { handlingStateOf } from "~/modules/inbox/lib/state";

import type { ConversationStatus } from "~/modules/inbox/lib/state";

/** What a contact's conversation list says for each stored status. */
const LABELS: Record<ConversationStatus, { ar: string; en: string }> = {
  active: { ar: "مفتوحة", en: "Open" },
  waiting: { ar: "بانتظار موظف", en: "Waiting for a teammate" },
  human_handling: { ar: "لدى فريقك", en: "With your team" },
  // An external helpdesk owns it.
  escalated: { ar: "صندوق خارجي", en: "External inbox" },
  closed: { ar: "محلولة", en: "Resolved" },
};

describe("a contact's conversation status", () => {
  it.each(["ar", "en"] as const)("names each status (%s)", async (locale) => {
    const { t } = await getTranslation({ locale, ns: "dashboard" });
    const statuses = Object.keys(LABELS) as ConversationStatus[];
    expect(
      Object.fromEntries(
        statuses.map((s) => [s, t(`contacts.conversationStatus.${s}`)]),
      ),
    ).toEqual(Object.fromEntries(statuses.map((s) => [s, LABELS[s][locale]])));
    // The two waiting-or-elsewhere states say the same as the inbox.
    for (const status of ["waiting", "escalated"] as const) {
      expect(t(`contacts.conversationStatus.${status}`)).toBe(
        t(`inbox.handling.${handlingStateOf(status)}`),
      );
    }
  });
});
