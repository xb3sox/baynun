import { buttonVariants } from "@workspace/ui-web/button";

import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import { OpeningPicture } from "./opening-picture";
import { Container } from "./primitives";
import { ProductShot } from "./product-shot";
import { Rich } from "./rich";

/**
 * The opening (BRAND §1.2, #1057): what the agent does, the one action, and
 * the proof in the first screen: four customers' own words, each joined to the
 * row it becomes in the owner's dashboard. The text is painted at once; only
 * the lines are drawn in.
 */
export const Hero = async () => {
  const [{ t }, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getSession(),
  ]);

  return (
    <section aria-labelledby="hero-title" className="pt-16 sm:pt-20">
      <Container className="flex flex-col items-center text-center">
        <h1
          id="hero-title"
          className="font-heading max-w-5xl text-[clamp(2.25rem,4.4vw,3.75rem)] leading-[1.05] font-semibold tracking-[-0.03em] text-balance [[lang=ar]_&]:leading-[1.25]"
        >
          <Rich
            k="landing.hero.title"
            components={{
              line: <span className="block" />,
              yours: <span className="text-primary" />,
            }}
          />
        </h1>
        <div className="mt-6 flex max-w-2xl flex-col items-center gap-8">
          <p className="text-muted-foreground text-base leading-relaxed text-balance sm:text-lg">
            {t("landing.hero.ledeShort")}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <CtaButton
              initialSession={session}
              label={t("landing.hero.primaryCta")}
              className={buttonVariants({ size: "lg" })}
            />
            <a
              href="#how"
              className={buttonVariants({
                size: "lg",
                variant: "outline",
                className: "font-semibold",
              })}
            >
              {t("landing.hero.secondaryCta")}
            </a>
          </div>
        </div>
      </Container>
      <ProductShot />
      <OpeningPicture />
    </section>
  );
};
