import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import site from "~/modules/marketing/layout/site.module.css";

/** The way on from every demo that cannot be used. */
export const NewDemoLink = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <TurboLink href={pathsConfig.marketing.demo.index} className={site.btn}>
      {t("demo.page.newDemo")}
    </TurboLink>
  );
};
