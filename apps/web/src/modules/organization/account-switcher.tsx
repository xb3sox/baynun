"use client";

import { memo, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@workspace/ui-web/command";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@workspace/ui-web/sidebar";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { RetryRow } from "~/modules/common/layout/dashboard/palette/retry-row";
import { normalizeSearchText } from "~/modules/common/records/normalize-search-text";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";
import { TurboLink } from "~/modules/common/turbo-link";
import { CreateOrganizationModal } from "~/modules/organization/create-organization";

import { useActiveOrganization } from "./hooks/use-active-organization";

export interface AccountSwitcherOrganization {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly logo?: string | null;
}

interface AccountSwitcherProps {
  /**
   * The organization the server already resolved. The query cache can be
   * empty on the server render and filled on the first client render
   * (whichever consumer creates the query first wins), so the name must not
   * depend on it alone.
   */
  readonly organization?: AccountSwitcherOrganization;
  /** `topbar`: a compact ghost button for the dashboard top bar. */
  readonly variant?: "sidebar" | "topbar";
}

/** Fewer workspaces than this are read faster than they are searched. */
const SEARCH_FROM = 8;

const ALL = "all-workspaces";
const CREATE = "create-workspace";
const ROW = "min-h-11 gap-2.5 px-2";

export const AccountSwitcher = memo<AccountSwitcherProps>(
  ({ organization: serverOrganization, variant = "sidebar" }) => {
    const { t } = useTranslation("common");
    const { isMobile } = useSidebar();
    const [open, setOpen] = useState(false);
    // Undefined until first asked for, so no page carries an unused dialog.
    const [isCreating, setIsCreating] = useState<boolean>();

    const { activeOrganization: queriedOrganization } = useActiveOrganization();
    const active = queriedOrganization ?? serverOrganization;
    const isTopbar = variant === "topbar";

    const content = (
      <>
        <Popover open={open} onOpenChange={setOpen} modal>
          <PopoverTrigger
            render={
              isTopbar ? (
                <Button
                  variant="ghost"
                  className="data-popup-open:bg-secondary max-w-80 min-w-0 shrink gap-2 px-2 pointer-coarse:min-h-11"
                />
              ) : (
                <SidebarMenuButton
                  size="lg"
                  className="data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
                />
              )
            }
          >
            {active ? (
              <WorkspaceLogo
                name={active.name}
                logo={active.logo}
                size={24}
                className={cn(isTopbar && "max-sm:hidden")}
              />
            ) : (
              <Icons.Building
                aria-hidden
                className="text-muted-foreground size-4.5 shrink-0"
              />
            )}
            {/* The visible name is part of the accessible name; the hidden
                words only add what the button does (label-in-name holds). */}
            {active ? (
              <span className="sr-only">{t("shell.switchWorkspace")}: </span>
            ) : null}
            {/* `dir` on the text itself cuts a long name at its own end. A
                phone gives it two lines (#287), room for the whole of it. */}
            <span
              dir="auto"
              className="min-w-0 truncate text-sm font-medium max-md:line-clamp-2 max-md:text-start max-md:leading-4.5 max-md:text-balance max-md:wrap-anywhere max-md:whitespace-normal"
            >
              {active ? active.name : t("shell.chooseWorkspace")}
            </span>
            <Icons.ChevronsUpDown
              aria-hidden
              className={cn(
                "text-muted-foreground size-3.5 shrink-0",
                !isTopbar && "ms-auto",
              )}
            />
          </PopoverTrigger>

          <PopoverContent
            className="w-80 max-w-[calc(100vw-1rem)] gap-0 rounded-xl p-0"
            align="start"
            side={isTopbar || isMobile ? "bottom" : "inline-end"}
            sideOffset={6}
          >
            <WorkspaceList
              active={active}
              onClose={() => setOpen(false)}
              onCreate={() => {
                setOpen(false);
                setIsCreating(true);
              }}
            />
          </PopoverContent>
        </Popover>

        {isCreating === undefined ? null : (
          <CreateOrganizationModal
            open={isCreating}
            onOpenChange={setIsCreating}
          />
        )}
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

function WorkspaceList({
  active,
  onClose,
  onCreate,
}: {
  readonly active: AccountSwitcherOrganization | undefined;
  readonly onClose: () => void;
  readonly onCreate: () => void;
}) {
  const { t } = useTranslation("common");
  const { data, isPending, error, refetch } = authClient.useListOrganizations();
  const organizations = data ?? [];
  const hasSearch = organizations.length >= SEARCH_FROM;
  const isLoading = !data && isPending;
  const hasFailed = !data && !isPending && !!error;

  return (
    <Command
      hasIcons
      label={t("shell.switchWorkspace")}
      defaultValue={active?.id ?? ALL}
      filter={matches}
    >
      {/* With a few workspaces the field is only the place the arrow keys
          start from: nobody sees it, and it opens no phone keyboard. */}
      <div className={cn(!hasSearch && "sr-only")}>
        <CommandInput
          readOnly={!hasSearch}
          aria-label={t(
            hasSearch ? "shell.searchWorkspaces" : "shell.switchWorkspace",
          )}
          placeholder={hasSearch ? t("shell.searchWorkspaces") : undefined}
        />
      </div>
      <CommandList className="max-h-none">
        {hasSearch ? (
          <CommandEmpty>{t("shell.noWorkspace")}</CommandEmpty>
        ) : null}
        {organizations.length > 0 ? (
          <CommandGroup className="supports-[animation-timeline:scroll()]:scroll-fade-y max-h-[min(19.75rem,calc(100dvh-14rem))] scroll-py-10 overflow-y-auto">
            {organizations.map((organization) => (
              <WorkspaceRow
                key={organization.id}
                value={organization.id}
                keywords={[organization.name, organization.slug]}
                href={
                  pathsConfig.dashboard.organization(organization.slug).index
                }
                isCurrent={organization.id === active?.id}
                onClose={onClose}
              >
                <WorkspaceLogo
                  name={organization.name}
                  logo={organization.logo}
                  size={24}
                />
                <span className="flex min-w-0 flex-1 flex-col items-start">
                  <span dir="auto" className="max-w-full truncate">
                    {organization.name}
                  </span>
                  {sharesName(organization, organizations) ? (
                    <span
                      dir="ltr"
                      className="text-muted-foreground max-w-full truncate text-xs"
                    >
                      {organization.slug}
                    </span>
                  ) : null}
                </span>
              </WorkspaceRow>
            ))}
          </CommandGroup>
        ) : null}
        {isLoading ? <LoadingRows /> : null}
        {hasFailed ? (
          <CommandGroup forceMount>
            <RetryRow
              id="workspaces"
              text={t("shell.workspacesError")}
              onRetry={() => void refetch()}
            />
          </CommandGroup>
        ) : null}

        <CommandGroup forceMount className="border-t">
          <WorkspaceRow
            value={ALL}
            href={pathsConfig.dashboard.user.index}
            forceMount
            onClose={onClose}
          >
            <RowIcon>
              <Icons.Building />
            </RowIcon>
            {t("shell.allWorkspaces")}
          </WorkspaceRow>
          <CommandItem
            forceMount
            value={CREATE}
            className={ROW}
            onSelect={onCreate}
          >
            <RowIcon>
              <Icons.Plus />
            </RowIcon>
            {t("shell.palette.createWorkspace")}
          </CommandItem>
        </CommandGroup>
      </CommandList>
      {/* Read out here: a list may hold nothing but its options. */}
      <p role="status" className="sr-only">
        {isLoading ? t("loading") : hasFailed ? t("shell.workspacesError") : ""}
      </p>
    </Command>
  );
}

/**
 * A real link, so it opens in a new tab like any other. A click is the link's
 * own; Enter comes from the list, which has no link to press.
 */
function WorkspaceRow({
  href,
  isCurrent = false,
  onClose,
  children,
  ...props
}: Pick<
  React.ComponentProps<typeof CommandItem>,
  "value" | "keywords" | "forceMount" | "children"
> & {
  readonly href: string;
  readonly isCurrent?: boolean;
  readonly onClose: () => void;
}) {
  const router = useLocaleRouter();
  const isClick = useRef(false);

  return (
    <CommandItem
      {...props}
      asChild
      className={ROW}
      onSelect={() => {
        const fromLink = isClick.current;
        isClick.current = false;
        onClose();
        if (!fromLink && !isCurrent) router.push(href);
      }}
    >
      <TurboLink
        href={href}
        tabIndex={-1}
        aria-current={isCurrent ? "true" : undefined}
        onClick={(event) => {
          isClick.current = true;
          const isNewTab = event.metaKey || event.ctrlKey || event.shiftKey;
          if (isCurrent && !isNewTab) event.preventDefault();
        }}
      >
        {children}
        {isCurrent ? (
          <Icons.Check aria-hidden className="text-primary ms-auto size-4" />
        ) : null}
      </TurboLink>
    </CommandItem>
  );
}

function RowIcon({ children }: { readonly children: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className="text-muted-foreground flex size-6 shrink-0 items-center justify-center"
    >
      {children}
    </span>
  );
}

function LoadingRows() {
  return (
    <div aria-hidden className="p-1">
      {["w-36", "w-24", "w-40"].map((width) => (
        <div key={width} className="flex h-11 items-center gap-2.5 px-2">
          <Skeleton className="size-6 shrink-0" />
          <Skeleton className={cn("h-3 rounded-full", width)} />
        </div>
      ))}
    </div>
  );
}

/** By name or address, whatever the letter case or the Arabic spelling. */
function matches(_value: string, search: string, keywords?: string[]) {
  const text = normalizeSearchText((keywords ?? []).join(" "));
  const words = normalizeSearchText(search).split(" ").filter(Boolean);
  return words.every((word) => text.includes(word)) ? 1 : 0;
}

/** Two of the same name are told apart by their address. */
export function sharesName(
  organization: { readonly id: string; readonly name: string },
  all: readonly { readonly id: string; readonly name: string }[],
) {
  return all.some(
    (other) =>
      other.id !== organization.id &&
      other.name.trim() === organization.name.trim(),
  );
}
