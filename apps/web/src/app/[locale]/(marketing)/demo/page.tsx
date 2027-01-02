import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { DemoExample } from "~/modules/marketing/demo/demo-example";
import { DemoForm } from "~/modules/marketing/demo/demo-form";
import styles from "~/modules/marketing/demo/demo.module.css";
import { PageBand, PageHead, SitePage } from "~/modules/marketing/layout/page";

export const generateMetadata = getMetadata({
  title: "marketing:demo.title",
  description: "marketing:demo.description",
  canonical: pathsConfig.marketing.demo.index,
});

/** Try before signup (issue #580): a store URL in, a demo agent out. */
export default async function DemoPage() {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <SitePage>
      <PageBand aria-labelledby="demo-title" className={styles.demo}>
        <PageHead
          id="demo-title"
          title={t("demo.home.title")}
          line={t("demo.home.body")}
          className={styles.head}
        >
          <DemoForm />
        </PageHead>
        <DemoExample />
      </PageBand>
    </SitePage>
  );
}
