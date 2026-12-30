import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { UpdatePasswordForm } from "~/modules/auth/form/password/update";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { QuietLink } from "~/modules/auth/layout/auth-links";
import { TurboLink } from "~/modules/common/turbo-link";

export const generateMetadata = getMetadata({
  title: "auth:account.password.update.title",
});

interface UpdatePasswordPageProps {
  readonly searchParams: Promise<{
    readonly token?: string;
  }>;
}

const UpdatePassword = async ({ searchParams }: UpdatePasswordPageProps) => {
  const token = (await searchParams).token;
  const { t } = await getTranslation({ ns: "auth" });

  return (
    <AuthCard
      footer={
        <QuietLink href={pathsConfig.auth.login}>
          {t("account.password.forgot.back")}
        </QuietLink>
      }
    >
      <FocusCardHeader
        {...(token
          ? {
              title: t("account.password.update.header.title"),
              description: t("account.password.update.header.description"),
            }
          : {
              icon: <Icons.TriangleAlert />,
              title: t("account.password.update.invalidTitle"),
              description: t("account.password.update.invalid"),
            })}
      />
      {token ? (
        <UpdatePasswordForm token={token} />
      ) : (
        <TurboLink
          className={buttonVariants()}
          href={pathsConfig.auth.forgotPassword}
        >
          {t("account.password.update.newLink")}
        </TurboLink>
      )}
    </AuthCard>
  );
};

export default UpdatePassword;
