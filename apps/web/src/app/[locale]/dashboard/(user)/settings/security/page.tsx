import { redirect } from "next/navigation";

import { authConfig } from "~/config/auth";
import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getConfiguredSocialProviders } from "~/lib/auth/social-providers";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { EditEmail } from "~/modules/user/settings/general/edit-email";
import { Accounts } from "~/modules/user/settings/security/accounts";
import { EditPassword } from "~/modules/user/settings/security/edit-password";
import { Passkeys } from "~/modules/user/settings/security/passkeys";
import { Sessions } from "~/modules/user/settings/security/sessions";
import { TwoFactorAuthentication } from "~/modules/user/settings/security/two-factor/two-factor";

import env from "../../../../../../../env.config";

export const generateMetadata = getMetadata({
  title: "auth:account.settings.security.title",
  description: "auth:account.settings.security.description",
});

export default async function SettingsPage() {
  const session = await getSession();

  if (!session?.user) {
    return redirect(pathsConfig.auth.login);
  }

  const { user } = session;
  const { t } = await getTranslation({ ns: "auth" });

  return (
    <>
      <SettingsHeading
        title={t("account.settings.security.title")}
        description={t("account.settings.security.description")}
      />
      <EditEmail user={user} />
      <EditPassword />
      <Accounts
        connectable={getConfiguredSocialProviders(
          authConfig.providers.oAuth,
          env,
        )}
      />
      {authConfig.providers.passkey && <Passkeys />}
      <TwoFactorAuthentication />
      <Sessions />
    </>
  );
}
