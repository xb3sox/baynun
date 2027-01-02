import { createHash } from "node:crypto";

import { getLanguageDirection } from "@workspace/i18n";

/**
 * The page behind "Stop emails about this conversation". A business's own
 * customer reads it, so it names neither Baynun nor the business. One HTML
 * answer: no script, font, image or `style` attribute.
 */
const COPY = {
  ar: {
    ask: {
      title: "هل تريد إيقاف رسائل البريد؟",
      body: "لن تصلك رسائل بريد عن الردود في هذه المحادثة.",
      action: "إلغاء الاشتراك",
    },
    unsubscribed: {
      title: "تم إلغاء اشتراكك",
      body: "لن نرسل إليك رسائل أخرى عن هذه المحادثة.",
    },
    invalid: {
      title: "هذا الرابط لا يعمل",
      body: "افتح أحدث رسالة وصلتك واستخدم الرابط الذي فيها.",
    },
  },
  en: {
    ask: {
      title: "Stop email updates?",
      body: "You will no longer get emails about replies in this conversation.",
      action: "Unsubscribe",
    },
    unsubscribed: {
      title: "You are unsubscribed",
      body: "We will not email you about this conversation again.",
    },
    invalid: {
      title: "This link does not work",
      body: "Open the newest email and use the link in it.",
    },
  },
} as const;

const STYLE = [
  "*{box-sizing:border-box}",
  'body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:#fcfcfd;color:#17171c;font:16px/1.6 system-ui,"Segoe UI",Tahoma,Arial,sans-serif}',
  "main{width:100%;max-width:400px;padding:32px;background:#fff;border:1px solid #e6e6eb;border-radius:12px}",
  "h1{margin:0 0 8px;font-size:20px;line-height:1.4;font-weight:600}",
  "p{margin:0;color:#5f606c;text-wrap:pretty}",
  "button{margin-top:24px;height:44px;padding:0 20px;border:0;border-radius:8px;background:#17171c;color:#fff;font:inherit;font-weight:600;cursor:pointer}",
  "button:focus-visible{outline:2px solid #17171c;outline-offset:2px}",
  "@media(max-width:480px){main{padding:24px}}",
  "@media(prefers-color-scheme:dark){body{background:#111114;color:#f2f2f5}main{background:#19191e;border-color:#2a2a32}p{color:#a4a5b1}button{background:#f2f2f5;color:#17171c}button:focus-visible{outline-color:#f2f2f5}}",
].join("");

/** Lets a content security policy allow this one style block. */
export const UNSUBSCRIBE_STYLE_HASH = `sha256-${createHash("sha256")
  .update(STYLE)
  .digest("base64")}`;

type UnsubscribePage = { lang: string } & (
  | { state: "ask"; token: string }
  | { state: "unsubscribed" | "invalid" }
);

/**
 * `ask` only asks for confirmation: mail scanners and link previews follow GET
 * links, so only the form's POST unsubscribes (#47).
 */
export function renderUnsubscribePage(page: UnsubscribePage): string {
  const lang = page.lang === "en" ? "en" : "ar";
  const { title, body } = COPY[lang][page.state];
  // An encoded token holds no quote or bracket that could end the attribute.
  const form =
    page.state === "ask"
      ? `<form method="post" action="?token=${encodeURIComponent(page.token)}"><button type="submit">${COPY[lang].ask.action}</button></form>`
      : "";

  return `<!doctype html><html lang="${lang}" dir="${getLanguageDirection(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="light dark"><title>${title}</title><style>${STYLE}</style></head><body><main data-state="${page.state}"><h1>${title}</h1><p>${body}</p>${form}</main></body></html>`;
}
