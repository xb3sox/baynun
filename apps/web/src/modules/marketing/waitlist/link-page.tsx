import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import styles from "~/modules/marketing/focused/focused.module.css";
import { SubmitButton } from "~/modules/marketing/focused/submit-button";
import { TaskCard } from "~/modules/marketing/focused/task-card";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import site from "~/modules/marketing/layout/site.module.css";

import { confirmWaitlistAction, unsubscribeWaitlistAction } from "./actions";

const ACTIONS = {
  confirm: confirmWaitlistAction,
  unsubscribe: unsubscribeWaitlistAction,
} as const;

interface WaitlistLinkPageProps {
  readonly kind: keyof typeof ACTIONS;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const first = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : "";

/**
 * The page an emailed waitlist link opens (issue #582). It asks for one
 * button press (a POST), so mail scanners that open links do not confirm or
 * unsubscribe anyone.
 */
export async function WaitlistLinkPage({
  kind,
  searchParams,
}: WaitlistLinkPageProps) {
  const [{ t }, locale, params] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
    searchParams,
  ]);
  const key = `waitlist.${kind}` as const;
  const id = first(params.id);
  const token = first(params.token);
  const answer = first(params.result);
  const result =
    answer === "done"
      ? "done"
      : answer === "invalid" || !id || !token
        ? "invalid"
        : null;
  // A confirm link that no longer works: ask for a new one.
  const canRetry = result === "invalid" && kind === "confirm";
  // The title says what happened, never what the page would have asked.
  const isBroken = result === "invalid";
  const title = isBroken
    ? t("waitlist.invalidTitle")
    : result === "done" && kind === "confirm"
      ? t("waitlist.confirm.doneTitle")
      : t(`${key}.title`);

  return (
    <TaskCard
      title={title}
      description={t(`${key}.${result ?? "description"}`)}
      result={result}
    >
      {result ? (
        <div className={styles.acts}>
          <TurboLink
            data-button
            href={canRetry ? "/#waitlist" : pathsConfig.index}
            className={cn(site.btn, !canRetry && site.two)}
          >
            {canRetry ? t("waitlist.form.submit") : t("waitlist.back")}
          </TurboLink>
          {isBroken && !canRetry && (
            <TurboLink
              href={pathsConfig.marketing.contact}
              className={pageStyles.link}
            >
              {t("contact.title")}
            </TurboLink>
          )}
        </div>
      ) : (
        <form action={ACTIONS[kind]} className={styles.acts}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="locale" value={locale} />
          <SubmitButton>{t(`${key}.submit`)}</SubmitButton>
        </form>
      )}
    </TaskCard>
  );
}
