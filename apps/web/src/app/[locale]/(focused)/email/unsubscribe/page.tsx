import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import { unsubscribeBillingEmailAction } from "~/modules/marketing/email-unsubscribe/actions";
import styles from "~/modules/marketing/focused/focused.module.css";
import { SubmitButton } from "~/modules/marketing/focused/submit-button";
import { TaskCard } from "~/modules/marketing/focused/task-card";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import site from "~/modules/marketing/layout/site.module.css";

/** Emailed win-back unsubscribe link (issue #585): never indexed. */
export const generateMetadata = getMetadata({
  title: "marketing:emailUnsubscribe.title",
  robots: "noindex",
});

const first = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : "";

/**
 * The page the win-back email's unsubscribe link opens. It asks for one
 * button press (a POST), so mail scanners that open links change nothing.
 */
export default async function EmailUnsubscribePage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ t }, locale, params] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
    props.searchParams,
  ]);
  const userId = first(params.u);
  const token = first(params.t);
  const answer = first(params.result);
  const result =
    answer === "done"
      ? "done"
      : answer === "invalid" || !userId || !token
        ? "invalid"
        : null;

  return (
    <TaskCard
      title={t(
        result === "invalid"
          ? "waitlist.invalidTitle"
          : "emailUnsubscribe.title",
      )}
      description={t(`emailUnsubscribe.${result ?? "description"}`)}
      result={result}
    >
      {result ? (
        <div className={styles.acts}>
          <TurboLink
            data-button
            href={pathsConfig.index}
            className={cn(site.btn, site.two)}
          >
            {t("emailUnsubscribe.back")}
          </TurboLink>
          {result === "invalid" && (
            <TurboLink
              href={pathsConfig.marketing.contact}
              className={pageStyles.link}
            >
              {t("contact.title")}
            </TurboLink>
          )}
        </div>
      ) : (
        <form action={unsubscribeBillingEmailAction} className={styles.acts}>
          <input type="hidden" name="u" value={userId} />
          <input type="hidden" name="t" value={token} />
          <input type="hidden" name="locale" value={locale} />
          <SubmitButton>{t("emailUnsubscribe.submit")}</SubmitButton>
          <TurboLink href={pathsConfig.index} className={pageStyles.link}>
            {t("emailUnsubscribe.keep")}
          </TurboLink>
        </form>
      )}
    </TaskCard>
  );
}
