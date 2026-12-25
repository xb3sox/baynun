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
      <Hr className="e-rule border-border mt-10 mb-6" />
      <Text muted className="my-2">
        {tagline}
      </Text>
      {support && (
        <Text muted className="my-2">
          {supportLabel}{" "}
          <Link href={`mailto:${support}`} dir="ltr">
            {support}
          </Link>
        </Text>
      )}
      <Text muted className="my-2">
        <Link href={origin}>{name}</Link>
        {" · "}
        <Link href={`${origin}/${locale}/docs`}>{helpLabel}</Link>
      </Text>
    </>
  );
};
