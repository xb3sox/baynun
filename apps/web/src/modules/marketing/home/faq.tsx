import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { claims } from "~/config/claims";
import { getTranslation } from "~/lib/i18n";

import { FAQ_ITEMS, faqAnswerKey } from "./faq-items";
import styles from "./landing.module.css";
import { Container } from "./primitives";

/** What the page has not answered yet. Native disclosure: no client code. */
export const Faq = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <section id="faq" aria-labelledby="faq-title" className={styles.block}>
      <Container className={cn(styles.axis, styles.questions)}>
        <h2 id="faq-title" className="type-h2 text-balance">
          {t("landing.faq.title")}
        </h2>
        <div>
          {FAQ_ITEMS.map((item, index) => (
            <details key={item} open={index === 0} className={styles.question}>
              <summary>
                {t(`landing.faq.items.${item}.q`)}
                <Icons.Plus aria-hidden className="size-5 shrink-0" />
              </summary>
              <p className="type-body pb-6 text-pretty">
                {t(faqAnswerKey(item, claims))}
              </p>
            </details>
          ))}
        </div>
      </Container>
    </section>
  );
};
