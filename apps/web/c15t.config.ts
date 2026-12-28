import { policyRulePresets } from "@c15t/core";
import { defineConsentConfig, offline } from "@c15t/nextjs";

import { consentMessages } from "./src/lib/consent-messages";

const hasHostedBackend = Boolean(process.env.NEXT_PUBLIC_C15T_BACKEND_URL);

export default defineConsentConfig({
  mode: hasHostedBackend
    ? undefined
    : offline({
        policyRules: [
          policyRulePresets.europeOptIn(),
          policyRulePresets.californiaOptOut(),
          policyRulePresets.worldOptOutNoPrompt(),
        ],
      }),
  options: {
    consentCategories: ["necessary", "measurement"],
    legalLinks: {
      // The help page, until the privacy and cookie policies are published.
      privacyPolicy: { href: "/docs/privacy-and-data", target: "_self" },
    },
    i18n: {
      detectBrowserLanguage: false,
      messages: consentMessages,
    },
    theme: {
      slots: {
        consentBanner: {
          style: {
            maxWidth: "calc(var(--consent-banner-max-width) + 3rem)",
          },
        },
      },
    },
  },
});
