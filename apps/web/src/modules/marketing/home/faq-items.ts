import { claimKey } from "~/config/claims";

import type { Claims } from "~/config/claims";

/**
 * The questions left once the page has shown how the agent works. The visible
 * FAQ and the FAQPage JSON-LD both read this list, so they cannot drift apart.
 */
export const FAQ_ITEMS = [
  "whatsapp",
  "dialect",
  "install",
  "wrong",
  "booking",
] as const;

/** An answer without its markup, for structured data. */
export const toPlainAnswer = (answer: string) =>
  answer.replace(/<\/?[a-z][^>]*>/gi, "");

type FaqItem = (typeof FAQ_ITEMS)[number];

/**
 * The answer key for an FAQ item under the given claims (the WhatsApp answer
 * follows `whatsappLive`). The visible FAQ and its structured data both use
 * it, so they flip together.
 */
export const faqAnswerKey = (item: FaqItem, state: Claims) =>
  item === "whatsapp"
    ? claimKey("landing.faq.items.whatsapp.a", state.whatsappLive)
    : (`landing.faq.items.${item}.a` as const);
