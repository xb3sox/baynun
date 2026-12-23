import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { UpdatePasswordForm } from "~/modules/auth/form/password/update";
import { AuthHeader } from "~/modules/auth/layout/header";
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

  if (!token)
    return (
      <>
        <AuthHeader
          title={t("account.password.update.header.title")}
          description={t("account.password.update.invalid")}
        />
        <TurboLink
          className="text-primary inline-flex min-h-11 items-center justify-center underline"
          href={pathsConfig.auth.forgotPassword}
        >
          {t("account.password.update.newLink")}
        </TurboLink>
      </>
    );
  return (
    <>
      <AuthHeader
        title={t("account.password.update.header.title")}
        description={t("account.password.update.header.description")}
      />
      <UpdatePasswordForm token={token} />
    </>
  );
};

export default UpdatePassword;
