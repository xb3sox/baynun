import { Trans } from "@workspace/i18n";

import { Link, Text } from "./text";

import type { getTranslation } from "@workspace/i18n/server";

interface NotYouProps {
  readonly i18n: Awaited<ReturnType<typeof getTranslation>>["i18n"];
  readonly i18nKey:
    | "account.delete.email.disclaimer"
    | "account.email.change.email.disclaimer";
  readonly origin: string | null;
}

/**
 * Under an email that only a signed-in person can cause: if it was not the
 * reader, a stranger may be in the account. A password reset signs out every
 * device, and its page opens signed in or not.
 */
export const NotYou = ({ i18n, i18nKey, origin }: NotYouProps) => (
  <Text muted>
    <Trans
      i18n={i18n}
      ns="auth"
      i18nKey={i18nKey}
      components={{
        password: origin ? (
          <Link href={`${origin}/${i18n.language}/auth/password/forgot`} />
        ) : (
          <span />
        ),
      }}
    />
  </Text>
);
