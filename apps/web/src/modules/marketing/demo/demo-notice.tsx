import { getTranslation } from "~/lib/i18n";
import { HomeLogo } from "~/modules/marketing/focused/home-logo";
import { LegalLine } from "~/modules/marketing/focused/legal-line";
import { PageHead, SitePage } from "~/modules/marketing/layout/page";

import styles from "./demo.module.css";

interface DemoNoticeProps {
  readonly title: string;
  readonly description?: string;
  readonly children: React.ReactNode;
}

/** A demo without a chat: still reading, or no longer there. */
export async function DemoNotice({
  title,
  description,
  children,
}: DemoNoticeProps) {
  const { t } = await getTranslation({ ns: "common" });

  return (
    <SitePage className={styles.notice}>
      <HomeLogo name={t("wordmark")} />
      <div className={styles.message}>
        <PageHead
          title={title}
          line={description}
          className={styles.messageHead}
        />
        {children}
      </div>
      <LegalLine />
    </SitePage>
  );
}

/** What to try the moment the reading is done. */
export async function QuestionsToAsk() {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <div className="border-t pt-5 text-sm">
      <p id="demo-then-ask" className="text-muted-foreground">
        {t("demo.page.thenAsk")}
      </p>
      <ul
        aria-labelledby="demo-then-ask"
        className="mt-2 flex flex-col gap-1.5"
      >
        <li>{t("demo.prompts.shipping")}</li>
        <li>{t("demo.prompts.returns")}</li>
        <li>{t("demo.prompts.payment")}</li>
      </ul>
    </div>
  );
}
