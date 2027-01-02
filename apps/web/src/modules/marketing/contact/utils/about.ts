import { pathsConfig } from "~/config/paths";

import type { BillingPlan } from "@workspace/billing";

/** What a link can say a message is about; nothing else is read from it. */
export const CONTACT_ABOUT = [
  "starter",
  "growth",
  "founding",
] as const satisfies readonly (BillingPlan | "founding")[];

export type ContactAbout = (typeof CONTACT_ABOUT)[number];

/** The contact form, with its message started. */
export const contactPath = (about: BillingPlan | "founding") =>
  `${pathsConfig.marketing.contact}?${new URLSearchParams({ about })}`;

export const readAbout = (search: string): ContactAbout | undefined => {
  const about = new URLSearchParams(search).get("about");
  return CONTACT_ABOUT.find((known) => known === about);
};
