import { Img, Link, Text } from "react-email";

import { BRAND } from "@workspace/shared/constants";

import { env } from "../../../env";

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
  const helpCentre = locale ? `${origin}/${locale}/docs` : `${origin}/docs`;

  return (
    <>
      <Img
        src={`${origin}/images/logo.png`}
        alt={BRAND.name}
        height={45}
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
