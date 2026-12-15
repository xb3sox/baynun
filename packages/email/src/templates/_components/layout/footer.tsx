import { Img, Link, Text } from "react-email";

import { BRAND } from "@workspace/shared/constants";

import { env } from "../../../env";

/** Rendered width at 28 px tall; the PNGs are @2x. */
const LOCKUP_WIDTH = { ar: 90, en: 111 } as const;

interface FooterProps {
  readonly origin: string;
  readonly supportLabel: string;
  readonly helpLabel: string;
  readonly locale?: string;
}

export const Footer = ({
  origin,
  supportLabel,
  helpLabel,
  locale,
}: FooterProps) => {
  const support = env.CONTACT_EMAIL?.trim();
  // The horizontal lockup in the email's language (docs/BRAND.md §1.1).
  const lockup = locale === "en" ? "en" : "ar";
  const helpCentre = locale ? `${origin}/${locale}/docs` : `${origin}/docs`;

  return (
    <>
      <Img
        src={`${origin}/images/logo-${lockup}.png`}
        alt={BRAND.name}
        width={LOCKUP_WIDTH[lockup]}
        height={28}
        className="mt-12"
      />
      {support && (
        <Text className="text-muted-foreground leading-normal">
          {supportLabel}{" "}
          <Link
            href={`mailto:${support}`}
            dir="ltr"
            className="text-muted-foreground"
          >
            {support}
          </Link>
        </Text>
      )}
      <Text className="text-muted-foreground leading-normal">
        <Link
          href={helpCentre}
          className="text-muted-foreground"
          style={{ textDecoration: "underline" }}
        >
          {helpLabel}
        </Link>
      </Text>
      <Text className="text-muted-foreground max-w-[250px] leading-normal">
        <Link
          href={origin}
          className="text-muted-foreground"
          style={{ textDecoration: "underline" }}
        >
          {env.PRODUCT_NAME ?? BRAND.name}
        </Link>
      </Text>
    </>
  );
};
