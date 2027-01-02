"use client";

import { isKey, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@workspace/ui-web/breadcrumb";
import { SidebarTrigger } from "@workspace/ui-web/sidebar";

import { TurboLink } from "~/modules/common/turbo-link";
import { NotificationBell } from "~/modules/inbox/components/notification-bell";
import { AccountSwitcher } from "~/modules/organization/account-switcher";
import { UserNavigation } from "~/modules/user/user-navigation";

import { CommandPalette } from "./palette/command-palette";
import { useMenu } from "./sidebar/use-menu";

import type { Item, Menu } from "./sidebar/types";
import type { MemberRole, User } from "@workspace/auth";
import type { AccountSwitcherOrganization } from "~/modules/organization/account-switcher";

/**
 * The page behind the current one: shown only on a page of another page
 * (Settings, then Team). Everywhere else the page's own heading is enough. A
 * menu label such as Customers is not a page, so it is not a step.
 */
const findParent = (
  menu: Menu,
  isActive: (item: Item) => boolean,
): { parent: Item; page: Item } | null => {
  for (const { items } of menu) {
    for (const parent of items) {
      if (!parent.pages || !isActive(parent)) continue;
      const page = parent.pages.find(
        (child) => child.href !== parent.href && isActive(child),
      );
      if (page) return { parent, page };
    }
  }
  return null;
};

export const DashboardActionBar = ({
  menu,
  user,
  organization,
  role,
  switcher = true,
  latestChangelogAt = null,
}: {
  menu: Menu;
  user: User;
  organization?: AccountSwitcherOrganization;
  /** Their role in the workspace: what the search offers to do. */
  role?: MemberRole;
  /** ISO date of the newest changelog entry (the user menu marks it). */
  latestChangelogAt?: string | null;
  /** Workspace switcher before the breadcrumb (off in the admin area). */
  switcher?: boolean;
}) => {
  const { t, i18n } = useTranslation("common");
  const { isActive, isHere } = useMenu();

  const trail = findParent(menu, isActive);
  const area = menu[0]?.label;
  const label = (key: string) => (isKey(key, i18n, "common") ? t(key) : key);

  return (
    // Sticky top bar (shadcn sidebar-16 pattern, MIT): trigger, the
    // workspace switcher and, on a page of another page, where it belongs;
    // then search, notifications and the user menu at the end. Phones drop
    // the breadcrumb, and the whole bar while an inbox conversation is open
    // (#1058): its back button leads to the list.
    //
    // From md the page is a rounded frame. The bar carries the top of that
    // frame with it: 7 px of the canvas colour, then its edge and corners, so
    // the frame stands still while the page scrolls under it.
    //
    // The sides give way on a phone: with the text at 200% the four buttons
    // need all of the width.
    <header className="md:bg-sidebar sticky top-(--shell-banners,0px) z-10 shrink-0 max-md:in-[body:has([data-inbox-thread])]:hidden md:-mx-px md:-mt-2 md:pt-[7px]">
      <div className="bg-background flex h-14 items-center gap-2 border-b px-2 max-md:gap-0 max-md:px-[max(4px,calc(12px-0.25rem))] md:h-[calc(3.5rem+1px)] md:rounded-t-xl md:border-x md:border-t md:px-4">
        <SidebarTrigger className="size-9 max-md:size-[44px]! max-md:min-h-0! max-md:min-w-0! pointer-coarse:size-11" />
        {switcher ? (
          <AccountSwitcher organization={organization} variant="topbar" />
        ) : area ? (
          // Without a workspace, the name of the area stands in its place.
          <span className="truncate px-2 text-sm font-medium">
            {label(area)}
          </span>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-clip max-md:hidden">
          {trail ? (
            <>
              {switcher ? (
                <span aria-hidden className="text-muted-foreground text-sm">
                  /
                </span>
              ) : null}
              <Breadcrumb aria-label={t("breadcrumbLabel")} className="min-w-0">
                <BreadcrumbList className="flex-nowrap whitespace-nowrap">
                  <BreadcrumbItem>
                    <BreadcrumbLink
                      render={
                        <TurboLink href={trail.parent.href}>
                          {label(trail.parent.title)}
                        </TurboLink>
                      }
                    />
                  </BreadcrumbItem>
                  <BreadcrumbSeparator>/</BreadcrumbSeparator>
                  <BreadcrumbItem className="min-w-0">
                    {isHere(trail.page) ? (
                      <BreadcrumbPage className="truncate">
                        {label(trail.page.title)}
                      </BreadcrumbPage>
                    ) : (
                      // On a page below it (the audit log): the way back.
                      <BreadcrumbLink
                        className="truncate"
                        render={
                          <TurboLink href={trail.page.href}>
                            {label(trail.page.title)}
                          </TurboLink>
                        }
                      />
                    )}
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            </>
          ) : null}
        </div>

        <div
          className={cn(
            "ms-auto flex shrink-0 items-center gap-1 max-md:gap-0",
            // In px: with the text at 200% they still leave room for the
            // workspace's name.
            "max-md:*:size-[44px]! max-md:*:min-h-0! max-md:*:min-w-0! max-md:[&_[data-slot=avatar]]:size-[32px]",
            // The bell's own room parts the search from the picture; without it
            // they need some.
            !organization && "md:gap-3",
          )}
        >
          <CommandPalette menu={menu} organization={organization} role={role} />
          {organization ? (
            <NotificationBell
              organizationId={organization.id}
              organizationSlug={organization.slug}
            />
          ) : null}
          <UserNavigation
            user={user}
            variant="topbar"
            latestChangelogAt={latestChangelogAt}
          />
        </div>
      </div>
    </header>
  );
};
