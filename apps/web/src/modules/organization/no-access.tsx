"use client";

import { useTranslation } from "@workspace/i18n";

import { authClient } from "~/lib/auth/client";
import { SidebarLogo } from "~/modules/common/layout/dashboard/sidebar/index";
import { UserNavigation } from "~/modules/user/user-navigation";

import {
  CreateWorkspaceButton,
  OrganizationPicker,
} from "./organization-picker";

import type { User } from "@workspace/auth";

/**
 * In place of a workspace this person is not in. A wrong address reads the
 * same, so the page never tells whether a workspace exists. Creating one is a
 * choice here: nobody is sent to setup and starts a second business by mistake.
 */
export function NoAccess({ user }: { user: User }) {
  const { t } = useTranslation("organization");
  const { data: workspaces } = authClient.useListOrganizations();

  return (
    <div className="flex min-h-svh w-full flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between border-b px-2 md:px-4">
        <SidebarLogo />
        <UserNavigation user={user} variant="topbar" />
      </header>
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-120 flex-1 flex-col gap-6 px-4 py-12 outline-none md:py-24"
      >
        <div className="flex flex-col gap-2">
          <h1 className="text-xl font-semibold text-balance">
            {t("noAccess.title")}
          </h1>
          <p className="text-muted-foreground text-sm text-pretty">
            {t("noAccess.description")}
          </p>
        </div>
        {/* The page already says it when there is no other one. */}
        {workspaces?.length === 0 ? null : <OrganizationPicker />}
        <div>
          <CreateWorkspaceButton variant="outline" />
        </div>
      </main>
    </div>
  );
}
