import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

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
  const result = first(params.result);
  const id = first(params.id);
  const token = first(params.token);
  const message =
    result === "done"
      ? t(`${key}.done`)
      : result === "invalid" || !id || !token
        ? t(`${key}.invalid`)
        : null;

  return (
    <Section>
      <SectionHeader>
        <SectionTitle as="h1">{t(`${key}.title`)}</SectionTitle>
        <SectionDescription role={message ? "status" : undefined}>
          {message ?? t(`${key}.description`)}
        </SectionDescription>
      </SectionHeader>
      {message ? (
        <TurboLink
          href={
            result !== "done" && kind === "confirm"
              ? "/#waitlist"
              : pathsConfig.index
          }
          className={buttonVariants({ variant: "outline", size: "lg" })}
        >
          {result !== "done" && kind === "confirm"
            ? t("waitlist.retry")
            : t("waitlist.back")}
        </TurboLink>
      ) : (
        <form action={ACTIONS[kind]}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="locale" value={locale} />
          <button
            type="submit"
            className={buttonVariants({
              size: "lg",
              variant: kind === "unsubscribe" ? "destructive" : "default",
            })}
          >
            {t(`${key}.submit`)}
          </button>
        </form>
      )}
    </Section>
  );
}
