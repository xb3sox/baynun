import { config, isLocaleSupported, loadTranslation } from "@workspace/i18n";

// The public conversation uses a handful of labels from dashboard.agents.
// Keep them in the source catalogue alongside the inbox and preview labels.
const shared = new Set([
  "preChat",
  "retry",
  "scrollToLatest",
  "escalateError",
  "escalatedBanner",
  "escalating",
  "talkToHuman",
  "citationsHeading",
  "sendMessage",
  "poweredByBaynun",
]);

export async function hostedTranslations(locale: string) {
  const language = isLocaleSupported(locale) ? locale : config.defaultLocale;
  const dashboard = await loadTranslation(language, "dashboard");
  const source =
    "agents" in dashboard &&
    dashboard.agents &&
    typeof dashboard.agents === "object"
      ? dashboard.agents
      : {};
  const entries: [string, unknown][] = Object.entries(source);
  const agents = Object.fromEntries(
    entries.filter(([key]) => key.startsWith("hosted") || shared.has(key)),
  );
  return { [language]: { dashboard: { agents } } };
}
