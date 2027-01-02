import { cn } from "@workspace/ui";

import { claims } from "~/config/claims";
import { getTranslation } from "~/lib/i18n";
import site from "~/modules/marketing/layout/site.module.css";

import { FAQ_ITEMS, faqAnswerKey } from "./faq-items";
import styles from "./home.module.css";

/** What the page has not answered yet. Native disclosure: no client code. */
export const Faq = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <section id="faq" aria-labelledby="faq-title" className={styles.section}>
      <div className={cn(site.frame, styles.calm)}>
        <h2 id="faq-title">{t("landing.faq.title")}</h2>
        <div className={styles.faq}>
          {FAQ_ITEMS.map((item) => (
            <details key={item}>
              <summary>{t(`landing.faq.items.${item}.q`)}</summary>
              <p>{t(faqAnswerKey(item, claims))}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
};
