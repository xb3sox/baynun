import { Hr } from "react-email";

import { env } from "../../../env";
import { Link, Text } from "../text";

interface FooterProps {
  readonly origin: string;
  readonly locale: string;
  readonly name: string;
  readonly tagline: string;
  readonly supportLabel: string;
  readonly helpLabel: string;
}

export const Footer = ({
  origin,
  locale,
  name,
  tagline,
  supportLabel,
  helpLabel,
}: FooterProps) => {
  const support = env.CONTACT_EMAIL?.trim();

  return (
    <>
      <Hr className="e-rule border-border mt-6 mb-5 border-0 border-t border-solid" />
      <Text muted className="mb-1 text-balance">
        {tagline}
      </Text>
      {support && (
        <Text muted className="mb-1">
          {supportLabel}{" "}
          <Link href={`mailto:${support}`} dir="ltr">
            {support}
          </Link>
        </Text>
      )}
      <Text muted className="mb-0">
        <Link href={origin}>{name}</Link>
        {" · "}
        <Link href={`${origin}/${locale}/docs`}>{helpLabel}</Link>
      </Text>
    </>
  );
};
