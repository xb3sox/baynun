import { headers } from "next/headers";

import { getLocale } from "~/lib/i18n";

import env from "../../../../env.config";
import { SupportWidgetPresence } from "./support-widget-presence";

/**
 * Baynun's own chat widget (dogfood) for the help pages. Off unless
 * `SUPPORT_WIDGET_AGENT_ID` names an agent of this deployment: widget.js and
 * its API are same-origin, which the widget API always allows, so no CSP or
 * domain allowlist entry is needed.
 */
export const SupportWidget = async () => {
  const agentId = env.SUPPORT_WIDGET_AGENT_ID?.trim();
  if (!agentId) return null;

  const [locale, requestHeaders] = await Promise.all([getLocale(), headers()]);
  // Set by src/proxy.ts; the page CSP only runs nonced scripts.
  const nonce = requestHeaders.get("x-nonce") ?? undefined;

  return (
    <>
      <script
        async
        nonce={nonce}
        src="/widget.js"
        data-agent-id={agentId}
        data-lang={locale}
      />
      <SupportWidgetPresence agentId={agentId} lang={locale} />
    </>
  );
};
