"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams, usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { isKey, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback } from "@workspace/ui-web/avatar";
import { Button } from "@workspace/ui-web/button";
import {
  Command,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@workspace/ui-web/command";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";
import { automation } from "~/modules/inbox/lib/automation-api";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { contactLabel, handlingStateOf } from "~/modules/inbox/lib/state";
import { useRunMacro } from "~/modules/inbox/lib/use-run-macro";
import { sharesName } from "~/modules/organization/account-switcher";
import { CreateOrganizationModal } from "~/modules/organization/create-organization";

import { usePaletteActions } from "./actions";
import { arrangePalette, menuToEntries } from "./entries";
import { OPEN_PALETTE } from "./open-event";
import { MAX_CONVERSATIONS, palette, useAgentsFailure } from "./queries";
import { RetryRow, retryRowId } from "./retry-row";
import { useShortcutLabel } from "./use-shortcut-label";

import type { Menu } from "../sidebar/types";
import type { PaletteAction } from "./actions";
import type { PaletteEntry } from "./entries";
import type { MemberRole } from "@workspace/auth";

/** One letter matches half the customers, so the search waits for two. */
const MIN_CUSTOMER_SEARCH = 2;
const TYPING_PAUSE_MS = 250;

interface CommandPaletteProps {
  readonly menu: Menu;
  /** Set inside a workspace: its agents and customers can be searched too. */
  readonly organization?: { readonly id: string; readonly slug: string };
  readonly role?: MemberRole;
}

/**
 * Cmd/Ctrl+K (or the search button) opens the pages the viewer's role can use,
 * the workspace's agents and customers, and what can be done from anywhere.
 * Nothing is requested before it has been opened.
 */
export const CommandPalette = ({
  menu,
  organization,
  role = "member",
}: CommandPaletteProps) => {
  const { t } = useTranslation("common");
  const shortcut = useShortcutLabel();
  const [open, setOpen] = useState(false);
  // Undefined until first asked for, so no page carries an unused dialog.
  const [isCreating, setIsCreating] = useState<boolean>();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        // KeyK is the physical key, so Arabic layouts work too.
        (event.code === "KeyK" || event.key.toLowerCase() === "k") &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_PALETTE, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_PALETTE, onOpen);
    };
  }, []);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        // The visible "Search" is the name (label-in-name); the longer
        // description is the tooltip and the shortcut is announced.
        title={t(
          organization ? "shell.palette.open" : "shell.palette.openPersonal",
          { shortcut },
        )}
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => setOpen(true)}
        // The inbox has its own search on a phone; this one is in the menu.
        className="text-muted-foreground max-lg:size-9 max-lg:border-transparent max-lg:bg-transparent max-lg:px-0 max-lg:shadow-none max-md:size-11 max-md:in-[body:has([data-inbox-root])]:hidden lg:w-60 lg:justify-start lg:px-3 lg:shadow-none pointer-coarse:min-h-11 max-lg:pointer-coarse:size-11"
      >
        <Icons.Search
          aria-hidden
          className="max-lg:text-foreground size-4 shrink-0"
        />
        <span className="flex-1 text-start font-normal max-lg:sr-only">
          {t("search")}
        </span>
        <Key className="min-w-12 max-lg:hidden">{shortcut}</Key>
      </Button>

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title={t("shell.palette.title")}
        description={t("shell.palette.description")}
        // Ends in the middle of a row, so the list shows that it goes on.
        className="[&_[data-slot=command-list]]:max-h-[calc(round(down,min(34rem,100dvh_-_8rem)_-_0.8125rem,2.75rem)_+_0.8125rem)] md:[&_[data-slot=command-list]]:max-h-[calc(round(down,min(34rem,100dvh_-_12rem)_-_1.8125rem,2.25rem)_+_1.8125rem)]"
      >
        {/* Mounted with the window, so each opening starts empty. */}
        <PaletteSearch
          menu={menu}
          organization={organization}
          role={role}
          onClose={() => setOpen(false)}
          onCreateWorkspace={() => setIsCreating(true)}
        />
      </CommandDialog>

      {isCreating === undefined ? null : (
        <CreateOrganizationModal
          open={isCreating}
          onOpenChange={setIsCreating}
        />
      )}
    </>
  );
};

function PaletteSearch({
  menu,
  organization,
  role,
  onClose,
  onCreateWorkspace,
}: CommandPaletteProps & {
  readonly role: MemberRole;
  readonly onClose: () => void;
  readonly onCreateWorkspace: () => void;
}) {
  const { t, i18n } = useTranslation("common");
  const router = useLocaleRouter();
  const { conversationId, locale } = useParams<{
    conversationId?: string;
    locale?: string;
  }>();
  const openHref = usePathname().replace(`/${locale}`, "");
  const [query, setQuery] = useState("");
  // Stays on its row while others arrive around it.
  const [marked, setMarked] = useState("");
  const organizationId = organization?.id ?? "";
  const paths = organization
    ? pathsConfig.dashboard.organization(organization.slug)
    : null;

  const agents = useAgents(organizationId, { enabled: !!organization });
  const agentsFailure = useAgentsFailure(organizationId);

  const search = query.trim();
  const settled = useSettled(search);
  const searchesCustomers =
    !!organization && search.length >= MIN_CUSTOMER_SEARCH;
  const customers = useQuery({
    ...palette.queries.customers(organizationId, search),
    // Asked once the typing stops, and never for words already changed.
    enabled: searchesCustomers && settled === search,
  });

  // On an inbox thread the palette also runs macros on it (issue #479).
  const macroTarget = organization && conversationId ? conversationId : null;
  const macros = useQuery({
    ...automation.queries.macros(organizationId),
    enabled: !!macroTarget,
  });
  const { run: runMacro, isRunning: isMacroRunning } = useRunMacro(
    organizationId,
    macroTarget ?? "",
  );

  // Who to help next, before anything is typed. On an open conversation its
  // macros stand there instead.
  const showsConversations =
    !!organization && !macroTarget && search.length === 0;
  const conversations = useQuery({
    ...palette.queries.conversations(organizationId),
    enabled: showsConversations,
  });

  const workspaces = authClient.useListOrganizations();
  const actions = usePaletteActions({
    slug: organization?.slug,
    role,
    onCreateWorkspace,
  });

  const entries: PaletteAction[] = [
    ...menuToEntries(menu, (key) =>
      isKey(key, i18n, "common") ? t(key) : key,
    ),
    ...(showsConversations
      ? (conversations.data?.conversations ?? [])
      : []
    ).map((conversation) => ({
      id: `conversation:${conversation.id}`,
      label: contactLabel(conversation, t("shell.palette.noName")),
      href: paths?.inbox.conversation(conversation.id) ?? "",
      group: "conversations" as const,
      hint:
        handlingStateOf(conversation.status) === "waiting"
          ? t("shell.palette.waiting")
          : formatRelativeTime(conversation.lastMessageAt, i18n.language),
      icon: <PersonIcon name={conversation.contact?.name} />,
      isPerson: true,
    })),
    ...(paths ? agents.agents : []).map((agent) => ({
      id: `agent:${agent.id}`,
      label: agent.name,
      href: paths?.agents.detail(agent.id) ?? "",
      group: "agents" as const,
      icon: <Icons.MessagesSquare />,
    })),
    ...(organization ? [] : (workspaces.data ?? [])).map(
      (workspace, _, all) => ({
        id: `workspace:${workspace.id}`,
        label: workspace.name,
        href: pathsConfig.dashboard.organization(workspace.slug).index,
        group: "workspaces" as const,
        hint: sharesName(workspace, all) ? workspace.slug : undefined,
        icon: (
          <WorkspaceLogo
            name={workspace.name}
            logo={workspace.logo}
            size={24}
          />
        ),
      }),
    ),
    ...(searchesCustomers ? (customers.data?.contacts ?? []) : []).map(
      (customer) => {
        const reach = customer.phone ?? customer.email ?? undefined;
        const label = customer.name ?? reach ?? t("shell.palette.noName");
        return {
          id: `customer:${customer.id}`,
          label,
          href: paths?.contacts.contact(customer.id) ?? "",
          group: "customers" as const,
          hint: reach === label ? undefined : reach,
          icon: <PersonIcon name={customer.name} />,
          isPerson: true,
        };
      },
    ),
    ...(macroTarget ? (macros.data?.macros ?? []) : []).map((macro) => ({
      id: `macro:${macro.id}`,
      label: macro.name,
      href: "",
      group: "macros" as const,
      icon: <Icons.Zap />,
    })),
    ...actions,
  ];
  const groups = arrangePalette(entries, query, openHref);

  const headings: Record<PaletteEntry["group"], string> = {
    conversations: t("shell.palette.conversations"),
    navigate: t("shell.palette.pages"),
    agents: t("agents"),
    workspaces: t("yourWorkspaces"),
    customers: t("shell.palette.customers"),
    macros: t("shell.palette.macros"),
    actions: t("shell.palette.actions"),
  };

  /** What a group is still waiting for, or could not get. */
  const states: Partial<Record<PaletteEntry["group"], GroupState>> = {
    conversations: showsConversations
      ? {
          loading:
            conversations.isPending && t("shell.palette.conversationsLoading"),
          error: conversations.isError && t("shell.palette.conversationsError"),
          retry: conversations.refetch,
        }
      : undefined,
    agents: organization
      ? {
          loading: agents.isPending && t("shell.palette.loadingAgents"),
          error: agentsFailure.hasFailed && t("shell.palette.agentsError"),
          retry: agentsFailure.retry,
        }
      : undefined,
    workspaces:
      organization || workspaces.data
        ? undefined
        : {
            loading: workspaces.isPending && t("loading"),
            error: !!workspaces.error && t("shell.workspacesError"),
            retry: workspaces.refetch,
          },
    customers: searchesCustomers
      ? {
          loading: customers.isPending && t("shell.palette.customersLoading"),
          error: customers.isError && t("shell.palette.customersError"),
          retry: customers.refetch,
        }
      : undefined,
    macros: macroTarget
      ? {
          loading: macros.isPending && t("shell.palette.loadingMacros"),
          error: false,
          retry: macros.refetch,
        }
      : undefined,
  };
  const shown = groups.filter(({ group, entries: found }) => {
    const state = states[group];
    return found.length > 0 || state?.loading || state?.error;
  });
  const isEmpty = shown.length === 0;
  const rows = shown.flatMap(({ group, entries: found }) => [
    ...found.map((entry) => entry.id),
    ...(states[group]?.error ? [retryRowId(group)] : []),
  ]);
  // The first row there is takes the mark once, and keeps it.
  const current = rows.includes(marked) ? marked : (rows[0] ?? "");
  if (current !== marked) setMarked(current);

  const choose = (entry: PaletteAction) => {
    onClose();
    if (entry.group === "macros") {
      runMacro(entry.id.slice("macro:".length));
    } else if (entry.run) {
      entry.run();
    } else {
      router.push(entry.href);
    }
  };

  return (
    <Command
      hasIcons
      shouldFilter={false}
      loop
      label={t("shell.palette.title")}
      value={current}
      onValueChange={setMarked}
    >
      <CommandInput
        value={query}
        onValueChange={(value) => {
          setQuery(value);
          setMarked("");
        }}
        placeholder={
          organization ? t("shell.palette.placeholder") : t("search")
        }
        aria-label={t("shell.palette.title")}
      />
      <CommandList className={cn(isEmpty && "hidden")}>
        {shown.map(({ group, entries: found }) => {
          const state = states[group];
          return (
            <CommandGroup key={group} heading={headings[group]}>
              {found.map((entry) => (
                <PaletteItem
                  key={entry.id}
                  entry={entry}
                  disabled={group === "macros" && isMacroRunning}
                  onSelect={() => choose(entry)}
                />
              ))}
              {state?.loading ? (
                <LoadingRows
                  count={group === "conversations" ? MAX_CONVERSATIONS : 1}
                  isPeople={PEOPLE.has(group)}
                />
              ) : null}
              {state?.error ? (
                <RetryRow
                  id={group}
                  text={state.error}
                  onRetry={() => void state.retry()}
                />
              ) : null}
            </CommandGroup>
          );
        })}
      </CommandList>
      {/* Read out here: a list may hold nothing but its options. */}
      <p
        role="status"
        className={cn(
          isEmpty
            ? "text-muted-foreground px-4 py-8 text-center text-sm"
            : "sr-only",
        )}
      >
        {isEmpty
          ? t("shell.palette.empty")
          : shown
              .map(
                ({ group }) => states[group]?.error || states[group]?.loading,
              )
              .filter(Boolean)
              .join(" ")}
      </p>
      <KeyHints />
    </Command>
  );
}

const PaletteItem = ({
  entry,
  disabled,
  onSelect,
}: {
  entry: PaletteEntry;
  disabled?: boolean;
  onSelect: () => void;
}) => (
  <CommandItem
    value={entry.id}
    disabled={disabled}
    onSelect={onSelect}
    className="min-h-9 gap-2.5 pe-3 max-md:min-h-11 pointer-coarse:min-h-11"
  >
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center"
    >
      {entry.icon}
    </span>
    <span
      dir="auto"
      className={cn("min-w-0 truncate", entry.isPerson && "font-medium")}
    >
      {entry.label}
    </span>
    {entry.hint && (
      <span className="text-muted-foreground ms-auto flex max-w-1/2 shrink-0 ps-4 text-xs">
        {/* A phone number has no letters to tell its direction by. */}
        <span
          dir={entry.group === "customers" ? "ltr" : "auto"}
          className={cn(
            "truncate",
            // "yesterday" stands alone here.
            entry.group === "conversations" && "first-letter:uppercase",
          )}
        >
          {entry.hint}
        </span>
      </span>
    )}
  </CommandItem>
);

/** As in Contacts: a letter needs a name, a number gets a plain figure. */
function PersonIcon({ name }: { readonly name: string | null | undefined }) {
  if (name?.trim())
    return <PersonAvatar name={name} className="size-6 text-xs" />;
  return (
    <Avatar className="size-6">
      <AvatarFallback>
        <Icons.UserRound className="size-3.5" />
      </AvatarFallback>
    </Avatar>
  );
}

const PEOPLE = new Set<PaletteEntry["group"]>(["conversations", "customers"]);

interface GroupState {
  readonly loading: string | false;
  readonly error: string | false;
  readonly retry: () => unknown;
}

function LoadingRows({
  count,
  isPeople,
}: {
  readonly count: number;
  readonly isPeople: boolean;
}) {
  return Array.from({ length: count }, (_, row) => (
    <div
      key={row}
      aria-hidden
      className="flex h-9 items-center gap-2.5 px-2 max-md:h-11 pointer-coarse:h-11"
    >
      <span className="flex size-6 shrink-0 items-center justify-center">
        <Skeleton className={isPeople ? "size-6 rounded-full" : "size-4"} />
      </span>
      <Skeleton className={cn("h-3 rounded-full", row % 2 ? "w-28" : "w-40")} />
    </div>
  ));
}

/** As they are printed on the keyboard, in every language. */
const KEYS = { move: "↑↓", open: "Enter", close: "Esc" } as const;

function KeyHints() {
  const { t } = useTranslation("common");
  return (
    <div
      aria-hidden
      className="text-muted-foreground flex items-center gap-4 border-t px-4 py-2 text-xs max-md:hidden pointer-coarse:hidden"
    >
      <span className="flex items-center gap-1.5">
        <Key>{KEYS.move}</Key>
        {t("shell.palette.keysMove")}
      </span>
      <span className="flex items-center gap-1.5">
        <Key>{KEYS.open}</Key>
        {t("shell.palette.keysOpen")}
      </span>
      <span className="flex items-center gap-1.5">
        <Key>{KEYS.close}</Key>
        {t("shell.palette.keysClose")}
      </span>
    </div>
  );
}

function Key({
  className,
  children,
}: {
  readonly className?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <kbd
      aria-hidden
      dir="ltr"
      className={cn(
        "bg-secondary text-muted-foreground inline-flex h-5.5 min-w-5.5 items-center justify-center rounded-sm px-1.5 font-sans text-xs",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** The value once it has stopped changing. */
function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}
