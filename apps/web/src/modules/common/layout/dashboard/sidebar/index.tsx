"use client";

import React, { memo } from "react";

import { isKey, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import {
  SidebarGroup,
  SidebarMenuButton,
  SidebarMenuItem,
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

import { OPEN_PALETTE } from "../palette/open-event";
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
          {item.display ?? title}
          {badge && <span className="sr-only"> {badge.label}</span>}
        </span>
        {badge && <NavBadgePill text={badge.text} />}
      </SidebarMenuButton>
      {/* The count has no room beside a lone icon; the link's name keeps it. */}
      {badge && (
        <span
          aria-hidden
          data-slot="inbox-nav-dot"
          className="bg-primary ring-sidebar pointer-events-none absolute end-1 top-1 hidden size-2 rounded-full ring-2 group-data-[collapsible=icon]:block"
        />
      )}
      {children}
    </SidebarMenuItem>
  );
};

interface Section {
  /** Read out only: space alone sets the groups apart. */
  readonly label?: string;
  /** Settings sits at the foot of the menu, wherever it is listed. */
  readonly isFoot?: boolean;
  readonly items: readonly Item[];
}

/**
 * Every page is one press away: an item with pages below it becomes a section
 * instead of a tree, and settings sit at the foot.
 */
const toSections = (menu: Menu): Section[] => {
  const sections: Section[] = [];
  for (const group of menu) {
    let open: Item[] = [];
    const close = () => {
      if (open.length > 0) sections.push({ label: group.label, items: open });
      open = [];
    };
    for (const item of group.items) {
      const children = item.menu?.flatMap((sub) => sub.items);
      if (children) {
        close();
        sections.push({ label: item.title, items: children });
      } else if (item.pages) {
        // Only settings list their pages beside the page itself.
        close();
        sections.push({ items: [item], isFoot: true });
      } else {
        open.push(item);
      }
    }
    close();
  }
  return sections;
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
    const { isActive, isHere } = useMenu();

    const label = (key: string) => (isKey(key, i18n, "common") ? t(key) : key);

    /**
     * Close the mobile sheet on navigation. The page you are on does not load
     * again; from a page below it (one agent), its item leads back to the list.
     */
    const onNavigate =
      (here: boolean) => (e: React.MouseEvent<HTMLElement>) => {
        if (here) e.preventDefault();
        setOpenMobile(false);
      };

    return (
      <Sidebar
        variant="inset"
        collapsible="icon"
        className="top-(--shell-banners,0px) h-[calc(100svh-var(--shell-banners,0px))]"
      >
        <SidebarHeader>{header ?? <SidebarLogo />}</SidebarHeader>

        <SidebarContent>
          {/* On a phone the inbox has no room for it in the top bar. */}
          <SidebarGroup className="px-2 py-1.5 md:hidden">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  className="h-11"
                  onClick={() => {
                    setOpenMobile(false);
                    window.dispatchEvent(new Event(OPEN_PALETTE));
                  }}
                >
                  <Icons.Search />
                  <span>{t("search")}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
          {toSections(menu).map((section, index) => (
            <SidebarGroup
              key={section.label ?? index}
              className={cn("px-2 py-1.5", section.isFoot && "mt-auto")}
            >
              <SidebarMenu
                className="gap-0.5"
                aria-label={section.label && label(section.label)}
              >
                {section.items.map((item) => {
                  const active = isActive(item);
                  return (
                    <NavMenuItem
                      key={item.href}
                      item={item}
                      title={label(item.title)}
                      organizationId={organization?.id}
                      buttonProps={{
                        tooltip: label(item.title),
                        className: "max-md:h-11 pointer-coarse:h-11",
                        onClick: onNavigate(isHere(item)),
                        isActive: active,
                        "aria-current": active ? "page" : undefined,
                      }}
                    />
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
