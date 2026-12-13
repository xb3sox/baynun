import { cannedResponse } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getTranslation } from "@workspace/i18n/server";

import type { Locale } from "@workspace/i18n";

/**
 * Starter saved replies for a new workspace (issue #64). The text lives in the
 * `dashboard` translations (`inbox.canned.defaults.*`) so both languages are
 * reviewed and parity-checked in one place. Arabic is the product default.
 * Lives in `@workspace/auth` so the `afterCreateOrganization` hook can seed a
 * new workspace (`@workspace/api` depends on auth, not the other way round).
 */
export async function getDefaultCannedResponses(
  language: Locale = "ar",
): Promise<{ title: string; body: string }[]> {
  const { t } = await getTranslation({ locale: language, ns: "dashboard" });
  return [
    {
      title: t("inbox.canned.defaults.greetingTitle"),
      body: t("inbox.canned.defaults.greetingBody"),
    },
    {
      title: t("inbox.canned.defaults.detailsTitle"),
      body: t("inbox.canned.defaults.detailsBody"),
    },
    {
      title: t("inbox.canned.defaults.followUpTitle"),
      body: t("inbox.canned.defaults.followUpBody"),
    },
    {
      title: t("inbox.canned.defaults.thanksTitle"),
      body: t("inbox.canned.defaults.thanksBody"),
    },
  ];
}

/**
 * Inserts the default saved replies into a workspace. Idempotent: a title the
 * workspace already has is kept as is (`canned_response_workspace_title_idx`).
 * Returns only the rows it created.
 */
export async function seedDefaultCannedResponses(
  workspaceId: string,
  language: Locale = "ar",
) {
  const defaults = await getDefaultCannedResponses(language);
  return db
    .insert(cannedResponse)
    .values(defaults.map((reply) => ({ workspaceId, ...reply })))
    .onConflictDoNothing()
    .returning({
      id: cannedResponse.id,
      title: cannedResponse.title,
      body: cannedResponse.body,
    });
}
