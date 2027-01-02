import { getTranslation } from "~/lib/i18n";
import { MARKETING_NAMESPACES } from "~/lib/providers/namespaces";
import { SegmentTranslations } from "~/lib/providers/translations";
import { SkipLink } from "~/modules/common/skip-link";
import styles from "~/modules/marketing/focused/focused.module.css";
import { HomeLogo } from "~/modules/marketing/focused/home-logo";
import { LegalLine } from "~/modules/marketing/focused/legal-line";
import { SitePage } from "~/modules/marketing/layout/page";

/** One task from an emailed link: no menu, only the logo and the legal line. */
export default async function FocusedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { t } = await getTranslation({ ns: "common" });

  return (
    <SegmentTranslations namespaces={MARKETING_NAMESPACES}>
      <SkipLink />
      <SitePage className={styles.page}>
        <header>
          <HomeLogo name={t("wordmark")} />
        </header>
        <main id="main" tabIndex={-1} className="outline-none">
          {children}
        </main>
        <LegalLine />
      </SitePage>
    </SegmentTranslations>
  );
}
