import { HEARD_FROM_OPTIONS } from "@workspace/auth";

import { getLocale, getTranslation } from "~/lib/i18n";

import env from "../../../../env.config";
import { Container, SectionTitle } from "../home/primitives";
import { getCompanyIdentity } from "../layout/footer/company";
import { LazyWaitlistForm } from "./lazy-waitlist-form";

/**
 * Landing page waitlist (issue #582): email, store URL, platform and the
 * signup source (#564). The "How did you hear" answers are translated here:
 * the marketing segment does not ship the auth namespace.
 */
export const Waitlist = async () => {
  const [{ t }, { t: tAuth }] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getTranslation({ ns: "auth" }),
  ]);

  const { supportEmail } = getCompanyIdentity(env, await getLocale());

  const heardFrom = {
    label: tAuth("register.heardFrom.label"),
    placeholder: tAuth("register.heardFrom.placeholder"),
    items: HEARD_FROM_OPTIONS.map((value) => ({
      value,
      label: tAuth(`register.heardFrom.options.${value}`),
    })),
  };

  return (
    <section
      id="waitlist"
      aria-labelledby="waitlist-title"
      className="scroll-mt-20 pb-20 lg:pb-26"
    >
      <Container className="grid gap-8 md:grid-cols-2 md:gap-12">
        <div className="flex flex-col gap-3">
          <SectionTitle id="waitlist-title" text={t("waitlist.title")} />
          <p className="text-muted-foreground text-lg text-pretty">
            {t("waitlist.description")}
          </p>
          {supportEmail && (
            // The form is built in the browser: without JavaScript this is the way in.
            <noscript>
              <p>
                {t("waitlist.noScript")}{" "}
                <a
                  href={`mailto:${supportEmail}`}
                  dir="ltr"
                  className="text-primary font-medium underline underline-offset-4"
                >
                  {supportEmail}
                </a>
              </p>
            </noscript>
          )}
        </div>
        <LazyWaitlistForm heardFrom={heardFrom} />
      </Container>
    </section>
  );
};
