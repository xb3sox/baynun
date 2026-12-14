import { Badge } from "@workspace/ui-web/badge";
import { Icons } from "@workspace/ui-web/icons";

import { claimKey, claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

import { Container, SectionTitle } from "./primitives";

/**
 * Saudi-ready (#281), in the night band: the old security section and the
 * pricing note in one. Only statements the product backs today:
 * - riyals: plans are priced in SAR; the wording follows `paymentsLive`, and
 *   no prices are shown here (the pricing page owns them);
 * - isolation: workspace routes check membership (api `enforceMembership`);
 * - domains: the widget refuses origins off the agent's allow-list
 *   (api widget router, `widget.origin_not_allowed`);
 * - WhatsApp: "coming soon" until `whatsappLive`.
 * No compliance badges or "compliant" wording (LANDING_PAGE_AND_MARKETING.md);
 * the PDPL note follows the `pdplReviewed` claim (docs/MARKETING_HONESTY.md).
 */
export const SaudiReady = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  const items = [
    {
      key: "riyals",
      icon: Icons.CreditCard,
      body: claimKey("landing.pricing.body", claims.paymentsLive),
      isSoon: false,
    },
    {
      key: "isolation",
      icon: Icons.Building,
      body: "landing.security.items.isolation.body",
      isSoon: false,
    },
    {
      key: "domains",
      icon: Icons.Globe2,
      body: "landing.security.items.domains.body",
      isSoon: false,
    },
    {
      key: "whatsapp",
      icon: Icons.MessageCircle,
      body: claimKey(
        "landing.security.items.whatsapp.body",
        claims.whatsappLive,
      ),
      isSoon: !claims.whatsappLive,
    },
  ] as const;

  return (
    <section
      id="saudi-ready"
      aria-labelledby="saudi-ready-title"
      className="night dark scroll-mt-20 py-20 sm:py-28"
    >
      <Container className="flex flex-col gap-12">
        <div className="reveal grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] lg:items-end lg:gap-16">
          <SectionTitle
            id="saudi-ready-title"
            text={t("landing.security.title")}
          />
          <p className="text-muted-foreground max-w-xl text-base text-pretty sm:text-lg">
            {t("landing.security.body")}
          </p>
        </div>

        <ul className="grid gap-x-8 gap-y-10 border-t pt-10 sm:grid-cols-2 lg:grid-cols-4">
          {items.map(({ key, icon: Icon, body, isSoon }) => (
            <li key={key} className="reveal flex flex-col gap-3">
              <Icon aria-hidden className="size-5 text-(--brand-highlight)" />
              <h3 className="font-heading flex flex-wrap items-center gap-2 text-lg font-semibold">
                {t(`landing.security.items.${key}.title`)}
                {isSoon && (
                  <Badge variant="secondary">
                    {t("landing.features.channels.soon")}
                  </Badge>
                )}
              </h3>
              <p className="text-muted-foreground text-sm text-pretty">
                {t(body)}
              </p>
            </li>
          ))}
        </ul>

        <p className="text-muted-foreground flex max-w-3xl items-start gap-2 text-sm text-pretty">
          <Icons.Info aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {t(claimKey("landing.security.note", claims.pdplReviewed))}{" "}
            <TurboLink
              href={pathsConfig.marketing.legal("privacy-policy")}
              className="text-foreground font-medium underline underline-offset-4"
            >
              {t("landing.security.link")}
            </TurboLink>
          </span>
        </p>
      </Container>
    </section>
  );
};
