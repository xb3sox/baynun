import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { redirect } from "next/navigation";

import { handle } from "@workspace/api/utils";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { createQueryClient } from "~/lib/query/utils";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardHeader,
  SettingsCardTitle,
  SettingsForm,
} from "~/modules/common/layout/dashboard/settings-card";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { organization } from "~/modules/organization/lib/api";
import { DeleteAccount } from "~/modules/user/settings/general/delete-account";
import { EditAvatar } from "~/modules/user/settings/general/edit-avatar";
import { EditEmail } from "~/modules/user/settings/general/edit-email";
import { EditName } from "~/modules/user/settings/general/edit-name";
import { Preferences } from "~/modules/user/settings/general/preferences";

export const generateMetadata = getMetadata({
  title: "auth:account.settings.title",
  description: "auth:account.settings.header.description",
});

export default async function SettingsPage() {
  const session = await getSession();

  if (!session?.user) {
    return redirect(pathsConfig.auth.login);
  }

  const { user } = session;
  const { t } = await getTranslation({ ns: "auth" });

  // The delete card renders its final state (blockers, enabled button) in
  // the server HTML instead of a disabled placeholder that changes after
  // hydration. The billing summary it also reads comes from the layout. On
  // failure nothing is seeded: the card stays disabled and the client
  // fetches, while the other settings still render.
  // Its own client, not the request-shared one: the layout renders in
  // parallel and would otherwise dehydrate this query as "pending", which
  // makes the client hydrate it after the first render (React #418).
  const queryClient = createQueryClient();
  await queryClient.prefetchQuery({
    ...organization.queries.getBlockingAccountDeletion(user.id),
    queryFn: () =>
      handle(api.organizations["blocking-account-deletion"].$get)({}),
  });

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <SettingsHeading
        title={t("account.settings.header.title")}
        description={t("account.settings.header.description")}
      />
      <SettingsForm>
        <SettingsCard>
          <SettingsCardHeader>
            <SettingsCardTitle>
              {t("account.settings.profile")}
            </SettingsCardTitle>
          </SettingsCardHeader>
          <SettingsCardContent className="flex flex-col gap-6">
            <EditAvatar user={user} />
            <EditName user={user} />
          </SettingsCardContent>
        </SettingsCard>
        <EditEmail user={user} />
        <Preferences />
        <DeleteAccount user={user} />
      </SettingsForm>
    </HydrationBoundary>
  );
}
