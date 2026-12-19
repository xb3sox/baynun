"use client";

import React, { memo } from "react";

import { isKey, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  useSidebar,
} from "@workspace/ui-web/sidebar";
import { SidebarMenu } from "@workspace/ui-web/sidebar";
import { SidebarContent, SidebarHeader } from "@workspace/ui-web/sidebar";
import { Sidebar } from "@workspace/ui-web/sidebar";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { Wordmark } from "~/modules/common/wordmark";
import {
  NavBadgePill,
  useNavBadge,
} from "~/modules/inbox/components/nav-badge";

import { useMenu } from "./use-menu";

import type { Item, Menu } from "./types";

/**
 * One nav link; a live badge (if any) adds screen-reader text to its name.
 * An item with children lists them right below it (#287): the main nav never
 * swaps for a sub-nav, and the list hides when the sidebar collapses to icons.
 */
const NavMenuItem = ({
  item,
  title,
  buttonProps,
  organizationId,
  children,
}: {
  item: Item;
  title: string;
  buttonProps: React.ComponentProps<typeof SidebarMenuButton>;
  organizationId: string | undefined;
  children?: React.ReactNode;
}) => {
  const badge = useNavBadge(item.badge, organizationId);

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        {...buttonProps}
        render={<TurboLink href={item.href} />}
      >
        {item.icon}
        <span>
          {title}
          {badge && <span className="sr-only"> {badge.label}</span>}
        </span>
        {badge && <NavBadgePill text={badge.text} />}
      </SidebarMenuButton>
      {children}
    </SidebarMenuItem>
  );
};

interface DashboardSidebarProps {
  readonly header?: React.ReactNode;
  readonly menu: Menu;
  readonly organization?: { readonly id: string };
}

/**
 * The navigation column. The workspace switcher and the user menu live in
 * the top bar (#271); the header carries the mark, linking to the site.
 */
export const DashboardSidebar = memo<DashboardSidebarProps>(
  ({ header, menu, organization }) => {
    const { t, i18n } = useTranslation("common");
    const { setOpenMobile } = useSidebar();
    const { isActive } = useMenu();

    const label = (key: string) => (isKey(key, i18n, "common") ? t(key) : key);

    /** Close the mobile sheet on navigation; the current page is not a link. */
    const onNavigate =
      (active: boolean) => (e: React.MouseEvent<HTMLElement>) => {
        if (active) {
          e.preventDefault();
        } else {
          setOpenMobile(false);
        }
      };

    return (
      <Sidebar
        variant="inset"
        collapsible="icon"
        className="top-(--banner-height,0px) h-[calc(100svh-var(--banner-height,0px))]"
      >
        <SidebarHeader>{header ?? <SidebarLogo />}</SidebarHeader>

        <SidebarContent>
          {menu.map((group, index) => (
            <SidebarGroup key={index}>
              {group.label && (
                <SidebarGroupLabel className="uppercase">
                  {label(group.label)}
                </SidebarGroupLabel>
              )}
              <SidebarMenu>
                {group.items.map((item) => {
                  const title = label(item.title);
                  const active = isActive(item);
                  const children = item.menu?.flatMap((sub) => sub.items);

                  return (
                    <NavMenuItem
                      key={item.href}
                      item={item}
                      title={title}
                      organizationId={organization?.id}
                      buttonProps={{
                        tooltip: title,
                        // A parent with its page listed below is only marked
                        // while collapsed to icons, when the list is hidden.
                        className: cn(
                          "max-md:h-11 pointer-coarse:h-11",
                          active &&
                            children &&
                            "group-data-[collapsible=icon]:bg-sidebar-accent group-data-[collapsible=icon]:text-sidebar-accent-foreground",
                        ),
                        // A parent opens its first page; only a leaf is current.
                        onClick: onNavigate(active && !children),
                        isActive: active && !children,
                      }}
                    >
                      {children && (
                        <SidebarMenuSub>
                          {children.map((child) => {
                            const childActive = isActive(child);
                            return (
                              <SidebarMenuSubItem key={child.href}>
                                <SidebarMenuSubButton
                                  isActive={childActive}
                                  aria-current={
                                    childActive ? "page" : undefined
                                  }
                                  className="max-md:h-10 pointer-coarse:h-10"
                                  onClick={onNavigate(childActive)}
                                  render={<TurboLink href={child.href} />}
                                >
                                  {child.icon}
                                  <span>{label(child.title)}</span>
                                </SidebarMenuSubButton>
                              </SidebarMenuSubItem>
                            );
                          })}
                        </SidebarMenuSub>
                      )}
                    </NavMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </SidebarContent>

        <SidebarRail />
      </Sidebar>
    );
  },
);

/** The mark and wordmark, linking to the site; the wordmark hides when collapsed. */
export const SidebarLogo = () => {
  const { t } = useTranslation("common");
  return (
    <TurboLink
      href={pathsConfig.index}
      className="focus-visible:outline-ring flex h-12 items-center gap-2 rounded-md px-2 outline-none group-data-[collapsible=icon]:px-0 focus-visible:outline-2 focus-visible:outline-solid"
    >
      {/* The name comes from text, not aria-label (label-in-name). */}
      <span className="sr-only">{t("wordmark")}</span>
      <Icons.Logo aria-hidden className="text-foreground size-7 shrink-0" />
      <span aria-hidden className="group-data-[collapsible=icon]:hidden">
        <Wordmark name={t("wordmark")} />
      </span>
    </TurboLink>
  );
};
