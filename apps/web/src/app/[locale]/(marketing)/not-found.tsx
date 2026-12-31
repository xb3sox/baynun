import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import { ShopPicture } from "~/modules/marketing/demo/demo-example";
import demo from "~/modules/marketing/demo/demo.module.css";
import { PageBand, PageHead, SitePage } from "~/modules/marketing/layout/page";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import reading from "~/modules/marketing/layout/reading.module.css";
import site from "~/modules/marketing/layout/site.module.css";

import shop from "../../../assets/home/coffee-shop.webp";

export default async function MarketingNotFound() {
  const { t } = await getTranslation({ ns: ["common", "marketing"] });

  return (
    <SitePage>
      <PageBand aria-labelledby="page-title" className={demo.demo}>
        <PageHead
          id="page-title"
          title={t("marketing:notFound.title")}
          line={t("marketing:notFound.line")}
          className={demo.head}
        >
          <div className={reading.acts}>
            <TurboLink
              data-button
              href={pathsConfig.index}
              className={site.btn}
            >
              {t("goBackHome")}
            </TurboLink>
            <TurboLink
              href={pathsConfig.marketing.docs.index}
              className={pageStyles.link}
            >
              {t("helpGuides")}
            </TurboLink>
          </div>
        </PageHead>
        <ShopPicture image={shop} />
      </PageBand>
    </SitePage>
  );
}
