import { CollectionType, getContentItems } from "@workspace/cms";

import { getLocale } from "~/lib/i18n";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";

import env from "../../../../env.config";
import { LegalLinks } from "./legal-links";

/** The site footer's legal links and company name, in one quiet line. */
export const LegalLine = async () => {
  const locale = await getLocale();
  const { legalName } = getCompanyIdentity(env, locale);
  const published = getContentItems({
    collection: CollectionType.LEGAL,
    locale,
  }).items.map(({ slug }) => slug);

  return (
    <footer className="text-muted-foreground flex w-full max-w-100 flex-wrap items-center gap-x-4 text-xs sm:w-auto sm:max-w-none sm:justify-center">
      <LegalLinks published={published} />
      {legalName ? <bdi>{legalName}</bdi> : null}
    </footer>
  );
};
