"use client";

import { useMutation } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";

import {
  config,
  getPathname,
  LocaleLabel,
  useTranslation,
} from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { auth } from "~/modules/auth/lib/api";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { setLocaleCookie } from "~/modules/common/i18n/actions";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { TurboLink } from "~/modules/common/turbo-link";
import { forgetDrafts } from "~/modules/inbox/lib/kept-draft";

const ROW = "min-h-9 gap-2.5 max-md:min-h-11 pointer-coarse:min-h-11";

export interface SetupUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

/** The way out of the first run: the account, the language, signing out. */
export function SetupMenu({ user }: { readonly user: SetupUser }) {
  const { t, i18n } = useTranslation(["common", "auth"]);
  const router = useLocaleRouter();
  const switchLanguage = useLanguageSwitch();
  const signOut = useMutation({
    ...auth.mutations.signOut,
    onSuccess: () => {
      forgetDrafts();
      router.replace(pathsConfig.index);
      router.refresh();
    },
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("common:shell.userMenu", {
              name: user.name,
              email: user.email,
            })}
            // The button is wider than the picture in it: the picture keeps
            // the page's margin.
            className="data-popup-open:bg-secondary -me-0.5 rounded-full max-md:-me-1.5 pointer-coarse:-me-1.5 pointer-coarse:size-11"
          >
            <PersonAvatar
              name={user.name || user.email}
              className="size-8 text-sm"
            />
          </Button>
        }
      />
      <DropdownMenuContent align="end" sideOffset={6} className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="py-2 font-normal">
            <bdi dir="ltr" className="block truncate">
              {user.email}
            </bdi>
          </DropdownMenuLabel>
          <DropdownMenuItem
            render={
              <TurboLink
                href={pathsConfig.dashboard.user.settings.index}
                className={ROW}
              >
                <Icons.Settings className="size-4" />
                {t("common:accountSettings")}
              </TurboLink>
            }
          />
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          aria-label={t("language.label")}
          value={i18n.language}
          onValueChange={(value) => {
            const next = config.locales.find((locale) => locale === value);
            if (next) void switchLanguage(next);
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
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className={ROW}
          onClick={() => signOut.mutate(undefined)}
        >
          <Icons.LogOut aria-hidden className="size-4 rtl:-scale-x-100" />
          {t("logout.cta")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Keeps the query: it says which step and which agent this is. */
function useLanguageSwitch() {
  const router = useRouter();
  const path = usePathname();
  const { i18n } = useTranslation();

  return async (locale: (typeof config.locales)[number]) => {
    await setLocaleCookie(locale);
    router.push(`${getPathname({ locale, path })}${window.location.search}`);
    router.refresh();
    await i18n.changeLanguage(locale);
  };
}
