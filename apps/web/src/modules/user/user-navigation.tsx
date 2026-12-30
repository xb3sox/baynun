"use client";

import { useMutation } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { memo } from "react";

import { hasAdminPermission } from "@workspace/auth";
import { Locale, LocaleLabel, config, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback, AvatarImage } from "@workspace/ui-web/avatar";
import { Badge } from "@workspace/ui-web/badge";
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
import { PersonAvatar } from "~/modules/common/records/person-avatar";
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

const ROW = "min-h-9 gap-2.5 max-md:min-h-11 pointer-coarse:min-h-11";
const LINK = `${ROW} flex w-full cursor-pointer items-center`;

const UnreadDot = ({ className }: { className?: string }) => (
  <span
    aria-hidden
    className={cn(
      "bg-primary ring-background size-1.5 rounded-full ring-2",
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
                className="data-popup-open:bg-secondary rounded-full pointer-coarse:size-11"
              >
                {/* Outside the picture, at the top: news, not "online". */}
                <span className="relative flex">
                  <UserPicture user={user} />
                  {whatsNew.isUnread ? (
                    <UnreadDot className="absolute end-0.5 top-0.5" />
                  ) : null}
                </span>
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
                <UserPicture user={user} />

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
          sideOffset={6}
          className="w-64 max-w-[calc(100vw-1rem)] rounded-xl"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className="flex items-center gap-2.5 py-2 font-normal">
              <UserPicture user={user} />
              <div className="flex min-w-0 flex-1 flex-col items-start">
                {user.name && (
                  <p
                    dir="auto"
                    className="max-w-full truncate text-sm font-medium"
                  >
                    {user.name}
                  </p>
                )}
                {user.email && (
                  <p
                    dir="ltr"
                    className="text-muted-foreground max-w-full truncate text-xs"
                  >
                    {user.email}
                  </p>
                )}
              </div>
            </DropdownMenuLabel>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              render={
                <TurboLink
                  href={pathsConfig.dashboard.user.settings.index}
                  className={LINK}
                  onClick={() => setOpenMobile(false)}
                >
                  <Icons.Settings className="size-4" />
                  {t("common:accountSettings")}
                </TurboLink>
              }
            />

            <DropdownMenuSub>
              <DropdownMenuSubTrigger className={ROW}>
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
                      className={ROW}
                    >
                      {LocaleLabel[locale]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSub>
              <DropdownMenuSubTrigger className={ROW}>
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
                      className={ROW}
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
              render={
                <TurboLink
                  href={pathsConfig.marketing.changelog.index}
                  className={LINK}
                  onClick={() => {
                    whatsNew.markRead();
                    setOpenMobile(false);
                  }}
                >
                  <Icons.Gift className="size-4" />
                  {t("shell.whatsNew")}
                  {whatsNew.isUnread ? (
                    <Badge className="bg-accent text-accent-foreground ms-auto">
                      {t("shell.whatsNewTag")}
                    </Badge>
                  ) : null}
                </TurboLink>
              }
            />
            <DropdownMenuItem
              render={
                <TurboLink
                  href={pathsConfig.marketing.docs.index}
                  className={LINK}
                  onClick={() => setOpenMobile(false)}
                >
                  <Icons.BookOpen className="size-4" />
                  {t("docs.label")}
                </TurboLink>
              }
            />
            <DropdownMenuItem
              render={
                <TurboLink
                  href={pathsConfig.marketing.contact}
                  className={LINK}
                  onClick={() => setOpenMobile(false)}
                >
                  <Icons.LifeBuoy className="size-4" />
                  {t("shell.help")}
                </TurboLink>
              }
            />
            {hasAdminPermission(user) && (
              <DropdownMenuItem
                render={
                  <TurboLink
                    href={pathsConfig.admin.index}
                    className={LINK}
                    onClick={() => setOpenMobile(false)}
                  >
                    <Icons.ShieldUser className="size-4" />
                    {t("common:admin")}
                  </TurboLink>
                }
              />
            )}
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            className={LINK}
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

/** The person's picture, or their initial on their own soft colour. */
function UserPicture({ user }: { readonly user: User }) {
  const name = user.name || user.email;
  if (!user.image) {
    return <PersonAvatar name={name} className="size-8 text-sm" />;
  }
  return (
    <Avatar aria-hidden className="size-8">
      <AvatarImage src={user.image} alt="" />
      <AvatarFallback>{Array.from(name)[0]?.toUpperCase()}</AvatarFallback>
    </Avatar>
  );
}

export const UserNavigationSkeleton = () => {
  return <Skeleton className="size-10 rounded-full" />;
};

UserNavigation.displayName = "UserNavigation";
