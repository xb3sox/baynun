import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import { HeroScene } from "./hero-scene";
import { Container, TwoTone } from "./primitives";

/**
 * Hero (#271, Mirsal): the night stage in both themes. A heavy, centred
 * display headline whose words rise on load (CSS only, the text is painted
 * on the first frame), one short lede, the CTAs, and below them the product
 * scene at real size: knowledge sources, the team inbox and the chat.
 */
export const Hero = async () => {
  const [{ t }, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getSession(),
  ]);

  const trust = [
    t("landing.hero.trust.free"),
    t("landing.hero.trust.noCard"),
    t("landing.hero.trust.languages"),
  ];

  return (
    <section
      aria-labelledby="hero-title"
      className="night dark relative isolate overflow-hidden"
    >
      {/* One soft glow behind the product; decorative only. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-[18rem] -z-10 h-[48rem] bg-[radial-gradient(55%_50%_at_50%_50%,color-mix(in_oklab,var(--glow)_22%,transparent),transparent_75%)] sm:top-[20rem]"
      />
      <Container className="flex flex-col items-center gap-7 pt-12 text-center sm:pt-16 lg:pt-20">
        <h1
          id="hero-title"
          className="font-heading max-w-[14ch] text-[2.75rem] leading-[1.04] font-extrabold tracking-[-0.035em] text-balance sm:text-6xl lg:text-7xl xl:text-[5.25rem] rtl:max-w-[16ch] rtl:text-[2.5rem] rtl:leading-[1.22] rtl:sm:text-[3.5rem] rtl:lg:text-[4.25rem] rtl:xl:text-[4.75rem]"
        >
          <TwoTone text={t("landing.hero.title")} animate />
        </h1>
        <p className="text-muted-foreground max-w-2xl text-lg text-pretty sm:text-xl">
          {t("landing.hero.lede")}
        </p>
        <div className="flex w-full flex-col justify-center gap-3 sm:w-auto sm:flex-row">
          <CtaButton
            initialSession={session}
            label={t("landing.hero.primaryCta")}
            className={buttonVariants({
              size: "lg",
              className: "h-12 px-6 text-base",
            })}
          />
          <a
            href="#how-it-works"
            className={buttonVariants({
              size: "lg",
              variant: "outline",
              className: "h-12 px-6 text-base",
            })}
          >
            {t("landing.hero.secondaryCta")}
            <Icons.ArrowDown aria-hidden className="size-4" />
          </a>
        </div>
        <ul className="text-muted-foreground flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm">
          {trust.map((item) => (
            <li key={item} className="inline-flex items-center gap-1.5">
              <Icons.Check aria-hidden className="text-success size-4" />
              {item}
            </li>
          ))}
        </ul>
      </Container>

      <Container className="mt-12 max-w-7xl sm:mt-16">
        <HeroScene />
      </Container>
    </section>
  );
};
