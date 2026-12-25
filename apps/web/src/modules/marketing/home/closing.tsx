import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import { Container, SectionTitle, Stage } from "./primitives";

/**
 * Final call to action (#271) on the indigo stage. Buttons swap
 * to paper on indigo (8.41:1) with a paper focus ring.
 */
export const FinalCta = async () => {
  const [{ t }, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getSession(),
  ]);

  const onStage =
    "focus-visible:outline-(--stage-indigo-ink) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid";

  return (
    <section aria-labelledby="final-title" className="py-20 sm:py-28">
      <Container>
        <Stage className="reveal flex flex-col items-center gap-6 px-6 py-16 text-center sm:px-12 sm:py-24">
          <SectionTitle
            id="final-title"
            text={t("landing.final.title")}
            size="lg"
            tone={false}
            className="max-w-3xl text-(--stage-indigo-ink)"
          />
          <p className="max-w-xl text-lg text-pretty text-(--stage-indigo-ink)">
            {t("landing.final.subtitle")}
          </p>
          <div className="flex w-full flex-col justify-center gap-3 sm:w-auto sm:flex-row">
            <CtaButton
              initialSession={session}
              label={t("landing.hero.primaryCta")}
              className={buttonVariants({
                size: "lg",
                className: `bg-(--stage-indigo-ink) text-base text-(--stage-indigo) hover:bg-white ${onStage}`,
              })}
            />
            <TurboLink
              href={pathsConfig.marketing.contact}
              className={buttonVariants({
                size: "lg",
                variant: "outline",
                className: `dark:border-input border-white/40 bg-transparent text-base text-(--stage-indigo-ink) hover:bg-white/10 hover:text-(--stage-indigo-ink) dark:bg-transparent dark:hover:bg-white/10 ${onStage}`,
              })}
            >
              {t("landing.final.secondary")}
              <Icons.ArrowRight
                aria-hidden
                className="size-4 rtl:-scale-x-100"
              />
            </TurboLink>
          </div>
        </Stage>
      </Container>
    </section>
  );
};
