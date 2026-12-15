"use client";

import { useMutation } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { memo } from "react";

import { hasAdminPermission } from "@workspace/auth";
import { Locale, LocaleLabel, config, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback, AvatarImage } from "@workspace/ui-web/avatar";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuGroup,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { SidebarMenuButton, useSidebar } from "@workspace/ui-web/sidebar";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { auth } from "~/modules/auth/lib/api";
import { useChangelogUnread } from "~/modules/changelog/use-changelog-unread";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { useLocaleSwitch } from "~/modules/common/i18n/controls";
import { TurboLink } from "~/modules/common/turbo-link";

import type { User } from "@workspace/auth";

const THEME_MODES = ["light", "dark", "system"] as const;
type ThemeChoice = (typeof THEME_MODES)[number];

const isThemeChoice = (value: unknown): value is ThemeChoice =>
  THEME_MODES.some((mode) => mode === value);

const isLocale = (value: string): value is Locale =>
  config.locales.some((locale) => locale === value);

interface UserNavigationProps {
  readonly user: User;
  /** `topbar`: an avatar button at the end of the dashboard top bar. */
  readonly variant?: "sidebar" | "topbar";
  /** ISO date of the newest changelog entry; drives the "What's new" dot. */
  readonly latestChangelogAt?: string | null;
}

const UnreadDot = ({ className }: { className?: string }) => (
  <span
    aria-hidden
    className={cn(
      "bg-primary ring-background size-2 rounded-full ring-2",
      className,
    )}
  />
);

export const UserNavigation = memo<UserNavigationProps>(
  ({ user, variant = "sidebar", latestChangelogAt = null }) => {
    const { t, i18n } = useTranslation(["common", "auth"]);
    const router = useLocaleRouter();
    const { theme, setTheme } = useTheme();
    const switchLocale = useLocaleSwitch();
    const { isMobile, setOpenMobile } = useSidebar();
    const { refetch } = authClient.useListOrganizations();
    const whatsNew = useChangelogUnread(user.id, latestChangelogAt);

    const signOut = useMutation({
      ...auth.mutations.signOut,
      onSuccess: async () => {
        router.replace(pathsConfig.index);
        router.refresh();
        await refetch();
      },
    });

    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            variant === "topbar" ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={[
                  t("common:shell.userMenu", {
                    name: user.name,
                    email: user.email,
                  }),
                  ...(whatsNew.isUnread
                    ? [t("common:shell.unreadUpdates")]
                    : []),
                ].join(", ")}
                className="data-popup-open:bg-accent relative rounded-full pointer-coarse:size-11"
              >
                {whatsNew.isUnread ? (
                  <UnreadDot className="absolute end-1 top-1 z-10" />
                ) : null}
                <Avatar className="size-7">
                  <AvatarImage src={user.image ?? undefined} alt="" />
                  <AvatarFallback>
                    <Icons.UserRound aria-hidden className="w-4" />
                  </AvatarFallback>
                </Avatar>
              </Button>
            ) : (
              <SidebarMenuButton
                size="lg"
                className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground relative"
              >
                {whatsNew.isUnread ? (
                  <>
                    <UnreadDot className="absolute start-1 top-1 z-10" />
                    <span className="sr-only">
                      {t("common:shell.unreadUpdates")}
                    </span>
                  </>
                ) : null}
                <Avatar className="size-8">
                  <AvatarImage src={user.image ?? undefined} alt="" />
                  <AvatarFallback>
                    <Icons.UserRound className="w-5" />
                  </AvatarFallback>
                </Avatar>

                <div className="grid flex-1 text-start text-sm leading-tight">
                  {user.name && (
                    <span className="truncate font-medium">{user.name}</span>
                  )}
                  {user.email && (
                    <span className="truncate text-xs">{user.email}</span>
                  )}
                </div>
                <Icons.EllipsisVertical className="ms-auto size-4" />
              </SidebarMenuButton>
            )
          }
        />

        <DropdownMenuContent
          side={variant === "topbar" || isMobile ? "bottom" : "inline-end"}
          align="end"
          sideOffset={4}
          className="w-60"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className="flex items-center gap-2 font-normal">
              <Avatar className="size-8">
                <AvatarImage src={user.image ?? undefined} alt={user.name} />
                <AvatarFallback>
                  <Icons.UserRound className="w-5" />
                </AvatarFallback>
              </Avatar>

              <div className="flex w-full min-w-0 flex-col space-y-1">
                {user.name && (
                  <p className="truncate text-sm leading-none font-medium">
                    {user.name}
                  </p>
                )}
                {user.email && (
                  <p className="text-muted-foreground truncate text-xs leading-none">
                    {user.email}
                  </p>
                )}
              </div>
            </DropdownMenuLabel>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              className="min-h-11 md:min-h-8"
              render={
                <TurboLink
                  href={pathsConfig.dashboard.user.settings.index}
                  className="flex w-full cursor-pointer items-center gap-1.5"
                  onClick={() => setOpenMobile(false)}
                >
                  <Icons.Settings className="size-4" />
                  {t("common:account")}
                </TurboLink>
              }
            />
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuGroup>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="min-h-11 md:min-h-8">
                <Icons.Globe2 className="text-muted-foreground size-4" />
                {t("language.label")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent side="inline-end">
                <DropdownMenuRadioGroup
                  value={i18n.language}
                  onValueChange={async (value) => {
                    if (!isLocale(value)) return;
                    setOpenMobile(false);
                    await switchLocale(value);
                    await i18n.changeLanguage(value);
                  }}
                >
                  {config.locales.map((locale) => (
                    <DropdownMenuRadioItem
                      closeOnClick
                      key={locale}
                      value={locale}
                      lang={locale}
                      className="min-h-11 md:min-h-8"
                    >
                      {LocaleLabel[locale]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="min-h-11 md:min-h-8">
                <Icons.Sun className="text-muted-foreground size-4 dark:hidden" />
                <Icons.Moon className="text-muted-foreground hidden size-4 dark:block" />
                {t("theme.title")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent side="inline-end">
                <DropdownMenuRadioGroup
                  value={isThemeChoice(theme) ? theme : "system"}
                  onValueChange={(value) => {
                    if (isThemeChoice(value)) setTheme(value);
                  }}
                >
                  {THEME_MODES.map((mode) => (
                    <DropdownMenuRadioItem
                      closeOnClick
                      key={mode}
                      value={mode}
                      className="min-h-11 md:min-h-8"
                    >
                      {t(`theme.mode.${mode}`)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuGroup>
            <DropdownMenuItem
              className="min-h-11 md:min-h-8"
              render={
                <TurboLink
                  href={pathsConfig.marketing.changelog.index}
                  className="flex w-full cursor-pointer items-center gap-1.5"
                  aria-label={
                    whatsNew.isUnread
                      ? t("shell.whatsNewUnread")
                      : t("shell.whatsNew")
                  }
                  onClick={() => {
                    whatsNew.markRead();
                    setOpenMobile(false);
                  }}
                >
                  <Icons.Gift className="size-4" />
                  {t("shell.whatsNew")}
                  {whatsNew.isUnread ? <UnreadDot className="ms-auto" /> : null}
                </TurboLink>
              }
            />
            <DropdownMenuItem
              className="min-h-11 md:min-h-8"
              render={
                <TurboLink
                  href={pathsConfig.marketing.docs.index}
                  className="flex w-full cursor-pointer items-center gap-1.5"
                  onClick={() => setOpenMobile(false)}
                >
                  <Icons.BookOpen className="size-4" />
                  {t("docs.label")}
                </TurboLink>
              }
            />
            <DropdownMenuItem
              className="min-h-11 md:min-h-8"
              render={
                <TurboLink
                  href={pathsConfig.marketing.contact}
                  className="flex w-full cursor-pointer items-center gap-1.5"
                  onClick={() => setOpenMobile(false)}
                >
                  <Icons.LifeBuoy className="size-4" />
                  {t("shell.help")}
                </TurboLink>
              }
            />
          </DropdownMenuGroup>

          {hasAdminPermission(user) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                render={
                  <TurboLink
                    href={pathsConfig.admin.index}
                    className="flex w-full cursor-pointer items-center gap-1.5"
                  >
                    <Icons.ShieldUser className="size-4" />
                    {t("common:admin")}
                  </TurboLink>
                }
              />
            </>
          )}

          <DropdownMenuSeparator />

          <DropdownMenuItem
            className="flex min-h-11 w-full cursor-pointer items-center gap-1.5 md:min-h-8"
            onClick={() => signOut.mutate(undefined)}
          >
            <Icons.LogOut aria-hidden className="size-4 rtl:-scale-x-100" />
            {t("logout.cta")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  },
);

export const UserNavigationSkeleton = () => {
  return <Skeleton className="size-10 rounded-full" />;
};

UserNavigation.displayName = "UserNavigation";
