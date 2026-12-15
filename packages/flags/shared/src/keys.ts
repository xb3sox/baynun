export const Flag = {
  DEMO: "demo",
  /** Dashboard WhatsApp connect flow and its API writes (#849). */
  WHATSAPP_CONNECT: "whatsapp-connect",
  /** Compare / alternatives pages and posts that name a competitor (#849). */
  COMPETITOR_PAGES: "competitor-pages",
} as const;

export type Flag = (typeof Flag)[keyof typeof Flag];
