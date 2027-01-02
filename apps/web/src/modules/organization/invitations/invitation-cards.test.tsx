// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { initializeServerI18n } from "@workspace/i18n/server";

import { InvitationEmailMismatch } from "./invitation-email-mismatch";
import { InvitationStart } from "./invitation-start";

import type { Namespace } from "i18next";

const locale = vi.hoisted(() => ({ current: "en" }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: locale.current }),
  useRouter: () => ({ prefetch: () => undefined }),
}));
vi.mock("~/lib/i18n", () => ({
  getTranslation: async ({ ns }: { ns: Namespace }) => {
    const i18n = await initializeServerI18n({
      locale: locale.current,
      defaultLocale: "ar",
      ns,
    });
    return { t: i18n.getFixedT(locale.current, ns), i18n };
  },
}));

// Not an address the page lets through: this is the second lock on the door.
const MARKUP = "<p>Pay here</p><bold>now</bold><email>x</email><br/>";

describe("an address on an invitation card", () => {
  it.each([
    ["en", InvitationEmailMismatch],
    ["ar", InvitationEmailMismatch],
    ["en", InvitationStart],
    ["ar", InvitationStart],
  ])("is shown as it was written, never as markup (%s)", async (lng, Card) => {
    locale.current = lng;
    const plain = renderToStaticMarkup(
      await Card({ invitationId: "inv_1", email: "sara@example.com" }),
    );
    document.body.innerHTML = plain;
    const count = document.body.querySelectorAll("*").length;

    document.body.innerHTML = renderToStaticMarkup(
      await Card({ invitationId: "inv_1", email: MARKUP }),
    );
    // Not one element more than for a plain address.
    expect(document.body.querySelectorAll("*")).toHaveLength(count);
    expect(document.body.querySelector("bdi")?.textContent).toBe(MARKUP);
  });
});
