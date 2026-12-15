/**
 * Beta flags (#849) the app under test was built with. The suite and the
 * build read the same environment, so specs assert the matching state: off
 * (the default) or on.
 */
export const isWhatsAppConnectOn =
  process.env.NEXT_PUBLIC_FLAG_WHATSAPP_CONNECT === "true";

export const isCompetitorPagesOn =
  process.env.NEXT_PUBLIC_FLAG_COMPETITOR_PAGES === "true";
