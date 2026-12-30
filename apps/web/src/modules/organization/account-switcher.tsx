"use client";

import { memo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback, AvatarImage } from "@workspace/ui-web/avatar";
import { Button } from "@workspace/ui-web/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@workspace/ui-web/command";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@workspace/ui-web/popover";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@workspace/ui-web/sidebar";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { TurboLink } from "~/modules/common/turbo-link";
import { CreateOrganizationModal } from "~/modules/organization/create-organization";

import { useActiveOrganization } from "./hooks/use-active-organization";

import type { User } from "@workspace/auth";

export interface AccountSwitcherOrganization {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly logo?: string | null;
}

interface AccountSwitcherProps {
  readonly user: User;
  /**
   * The organization the server already resolved. The query cache can be
   * empty on the server render and filled on the first client render
   * (whichever consumer creates the query first wins), so the avatar and plan
   * must not depend on it alone.
   */
  readonly organization?: AccountSwitcherOrganization;
  /** `topbar`: a compact ghost button for the dashboard top bar. */
  readonly variant?: "sidebar" | "topbar";
}

export const AccountSwitcher = memo<AccountSwitcherProps>(
  ({ user, organization: serverOrganization, variant = "sidebar" }) => {
    const { t } = useTranslation(["common", "auth", "organization"]);
    const { isMobile } = useSidebar();
    const router = useLocaleRouter();

    const [open, setOpen] = useState(false);
    const [createOrganizationOpen, setCreateOrganizationOpen] = useState(false);

    const { data: organizations } = authClient.useListOrganizations();
    const { activeOrganization: queriedOrganization } = useActiveOrganization();
    const activeOrganization = queriedOrganization ?? serverOrganization;
    const isTopbar = variant === "topbar";
    const label = activeOrganization
      ? activeOrganization.name
      : t("account.personal");

    const content = (
      <>
        <Popover open={open} onOpenChange={setOpen} modal>
          <PopoverTrigger
            render={
              isTopbar ? (
                <Button
                  variant="ghost"
                  className="data-popup-open:bg-accent h-auto min-h-9 max-w-44 min-w-0 shrink gap-2 px-1.5 py-1 sm:max-w-56 pointer-coarse:min-h-11"
                />
              ) : (
                <SidebarMenuButton
                  size="lg"
                  className="data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
                />
              )
            }
          >
            <Avatar className={cn(isTopbar ? "size-6 rounded-md" : "size-8")}>
              {activeOrganization ? (
                <>
                  <AvatarImage
                    src={activeOrganization.logo ?? undefined}
                    alt=""
                  />
                  <AvatarFallback
                    className={cn(
                      isTopbar &&
                        "bg-primary text-primary-foreground rounded-md",
                    )}
                  >
                    <span
                      className={cn(
                        "text-sm uppercase",
                        !isTopbar && "text-muted-foreground",
                      )}
                    >
                      {activeOrganization.name.charAt(0)}
                    </span>
                  </AvatarFallback>
                </>
              ) : (
                <>
                  <AvatarImage src={user.image ?? undefined} alt="" />
                  <AvatarFallback>
                    <Icons.UserRound className="w-5" />
                  </AvatarFallback>
                </>
              )}
            </Avatar>

            {/* The visible name is the accessible name; the hidden prefix
                  only adds what the button does (label-in-name holds). */}
            <span className="sr-only">
              {t("common:shell.switchWorkspace")}:{" "}
            </span>
            <div className="grid min-w-0 flex-1 text-start text-sm leading-tight">
              {/* Mobile wraps to two lines so the full name shows (#287);
                  bdi keeps a Latin name's ellipsis on its own end in RTL. */}
              <span
                dir="auto"
                className={cn(
                  "font-medium",
                  isTopbar
                    ? "line-clamp-2 [overflow-wrap:anywhere] whitespace-normal sm:block sm:max-w-56 sm:truncate"
                    : "truncate",
                )}
              >
                <bdi>{label}</bdi>
              </span>
              {activeOrganization && !isTopbar && (
                <span className="text-muted-foreground truncate text-xs">
                  <bdi dir="ltr">{activeOrganization.slug}</bdi>
                </span>
              )}
            </div>

            <Icons.ChevronsUpDown
              aria-hidden
              className={cn(
                "ms-auto",
                isTopbar && "text-muted-foreground size-3.5 shrink-0",
              )}
            />
          </PopoverTrigger>

          <PopoverContent
            className="w-60 rounded-lg p-0"
            align="start"
            side={isTopbar || isMobile ? "bottom" : "inline-end"}
            sideOffset={4}
          >
            <Command
              defaultValue={activeOrganization?.slug ?? "personal-account"}
            >
              <CommandInput placeholder={`${t("search")}...`} autoFocus />
              <CommandList>
                <CommandGroup>
                  <CommandItem
                    asChild
                    value="personal-account"
                    className="p-2"
                    onSelect={() => {
                      setOpen(false);
                      router.replace(pathsConfig.dashboard.user.index);
                    }}
                  >
                    <TurboLink href={pathsConfig.dashboard.user.index}>
                      <Avatar className="size-6">
                        <AvatarImage
                          src={user.image ?? undefined}
                          alt={user.name}
                        />
                        <AvatarFallback>
                          <Icons.UserRound className="size-3.5" />
                        </AvatarFallback>
                      </Avatar>
                      {t("account.personal")}
                      {!activeOrganization && (
                        <Icons.Check className="ms-auto" />
                      )}
                    </TurboLink>
                  </CommandItem>
                </CommandGroup>
                <CommandSeparator />
                {organizations && organizations.length > 0 && (
                  <>
                    <CommandGroup
                      heading={`${t("organizations")} (${organizations.length})`}
                    >
                      {organizations.map((organization) => (
                        <CommandItem
                          asChild
                          value={organization.slug}
                          key={organization.id}
                          className="p-2"
                          onSelect={() => {
                            router.replace(
                              pathsConfig.dashboard.organization(
                                organization.slug,
                              ).index,
                            );
                          }}
                        >
                          <TurboLink
                            href={
                              pathsConfig.dashboard.organization(
                                organization.slug,
                              ).index
                            }
                            className="leading-tight"
                          >
                            <Avatar className="size-6">
                              <AvatarImage
                                src={organization.logo ?? undefined}
                                alt={organization.name}
                              />
                              <AvatarFallback>
                                <span className="text-muted-foreground text-sm uppercase">
                                  {organization.name.charAt(0)}
                                </span>
                              </AvatarFallback>
                            </Avatar>
                            {organization.name}

                            {activeOrganization?.slug === organization.slug && (
                              <Icons.Check className="ms-auto" />
                            )}
                          </TurboLink>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                    <CommandSeparator />
                  </>
                )}

                <CommandGroup forceMount>
                  <CommandItem
                    className="p-2"
                    onSelect={() => setCreateOrganizationOpen(true)}
                  >
                    <div className="flex size-6 items-center justify-center rounded-md border bg-transparent">
                      <Icons.Plus className="size-4" />
                    </div>
                    {t("create.cta")}
                  </CommandItem>
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>

        <CreateOrganizationModal
          open={createOrganizationOpen}
          onOpenChange={setCreateOrganizationOpen}
        />
      </>
    );

    if (isTopbar) return content;

    return (
      <SidebarMenu>
        <SidebarMenuItem>{content}</SidebarMenuItem>
      </SidebarMenu>
    );
  },
);

AccountSwitcher.displayName = "AccountSwitcher";
