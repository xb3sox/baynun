import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import { unsubscribeBillingEmailAction } from "~/modules/marketing/email-unsubscribe/actions";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

/** Emailed win-back unsubscribe link (issue #585): never indexed. */
export const metadata = noindexMetadata;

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
  const result = first(params.result);
  const userId = first(params.u);
  const token = first(params.t);
  const message =
    result === "done"
      ? t("emailUnsubscribe.done")
      : result === "invalid" || !userId || !token
        ? t("emailUnsubscribe.invalid")
        : null;

  return (
    <Section>
      <SectionHeader>
        <SectionTitle as="h1">{t("emailUnsubscribe.title")}</SectionTitle>
        <SectionDescription role={message ? "status" : undefined}>
          {message ?? t("emailUnsubscribe.description")}
        </SectionDescription>
      </SectionHeader>
      {message ? (
        <TurboLink
          href={pathsConfig.index}
          className={buttonVariants({ variant: "outline", size: "lg" })}
        >
          {t("emailUnsubscribe.back")}
        </TurboLink>
      ) : (
        <form
          action={unsubscribeBillingEmailAction}
          className="flex flex-wrap items-center justify-center gap-3"
        >
          <TurboLink
            className={buttonVariants({ variant: "outline", size: "lg" })}
            href={pathsConfig.index}
          >
            {t("emailUnsubscribe.keep")}
          </TurboLink>
          <input type="hidden" name="u" value={userId} />
          <input type="hidden" name="t" value={token} />
          <input type="hidden" name="locale" value={locale} />
          <button
            type="submit"
            className={buttonVariants({ size: "lg", variant: "destructive" })}
          >
            {t("emailUnsubscribe.submit")}
          </button>
        </form>
      )}
    </Section>
  );
}
