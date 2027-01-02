import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { TurboLink } from "~/modules/common/turbo-link";

export const generateMetadata = getMetadata({
  title: "auth:account.email.change.page.title",
});

/**
 * Where both links of an email change lead, signed in or not: the first as it
 * is, the second with `step=changed`, and one that failed with `error`.
 */
const EmailChangePage = async ({
  searchParams,
}: {
  searchParams: Promise<{ step?: string; error?: string }>;
}) => {
  const [{ step, error }, session, { t }] = await Promise.all([
    searchParams,
    getSession(),
    getTranslation({ ns: "auth" }),
  ]);

  const { icon, title, description } = (() => {
    if (error === "INVALID_USER") {
      return {
        icon: <Icons.Info />,
        title: t("account.link.otherAccount.title"),
        description: t("account.link.otherAccount.description"),
      };
    }
    if (error) {
      return {
        icon: <Icons.TriangleAlert />,
        title: t("account.link.ended"),
        description: t("account.email.change.page.ended"),
      };
    }
    if (step === "changed") {
      return {
        icon: <Icons.CheckCircle2 />,
        title: t("account.email.change.page.done.title"),
        description: t("account.email.change.page.done.description"),
      };
    }
    return {
      icon: <Icons.Mail />,
      title: t("account.email.change.page.next.title"),
      description: t("account.email.change.page.next.description"),
    };
  })();

  return (
    <AuthCard>
      <FocusCardHeader icon={icon} title={title} description={description} />
      <TurboLink
        href={
          session?.user
            ? pathsConfig.dashboard.user.settings.index
            : pathsConfig.auth.login
        }
        className={buttonVariants({ variant: "outline" })}
      >
        {session?.user ? t("account.link.settings") : t("goToLogin")}
      </TurboLink>
    </AuthCard>
  );
};

export default EmailChangePage;
