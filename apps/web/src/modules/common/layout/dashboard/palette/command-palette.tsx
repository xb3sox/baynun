"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { getPathname, isKey, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@workspace/ui-web/command";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { automation } from "~/modules/inbox/lib/automation-api";
import { useRunMacro } from "~/modules/inbox/lib/use-run-macro";

import { filterPaletteEntries, menuToEntries } from "./entries";

import type { Menu } from "../sidebar/types";
import type { PaletteEntry } from "./entries";
import type { Locale } from "@workspace/i18n";

const SHORTCUT_HINT = "Ctrl K";

interface CommandPaletteProps {
  readonly menu: Menu;
  /** Set inside a workspace; agents load lazily the first time it opens. */
  readonly organization?: { readonly id: string; readonly slug: string };
}

/**
 * Cmd/Ctrl+K (or the search button) opens a list of the pages the viewer's
 * role can use plus the workspace's agents. The agent list is only requested
 * once the palette has been opened.
 */
export const CommandPalette = ({ menu, organization }: CommandPaletteProps) => {
  const { t, i18n } = useTranslation("common");
  const router = useRouter();
  const { locale, conversationId } = useParams<{
    locale?: string;
    conversationId?: string;
  }>();
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [query, setQuery] = useState("");

  const toggle = (next: boolean) => {
    setOpen(next);
    if (next) setHasOpened(true);
    else setQuery("");
  };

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
        setOpen((current) => {
          if (!current) setHasOpened(true);
          else setQuery("");
          return !current;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const agentsQuery = useAgents(organization?.id ?? "", {
    enabled: hasOpened && !!organization,
  });

  // On an inbox thread the palette also runs macros on it (issue #479).
  const macroTarget = organization && conversationId ? conversationId : null;
  const macrosQuery = useQuery({
    ...automation.queries.macros(organization?.id ?? ""),
    enabled: hasOpened && !!macroTarget,
  });
  const { run: runMacro, isRunning: isMacroRunning } = useRunMacro(
    organization?.id ?? "",
    macroTarget ?? "",
  );

  const entries = useMemo(() => {
    const translate = (title: string) =>
      isKey(title, i18n, "common") ? t(title) : title;
    const pages = menuToEntries(menu, translate);
    const agents: PaletteEntry[] = organization
      ? agentsQuery.agents.map((agent) => ({
          id: `agent:${agent.id}`,
          label: agent.name,
          href: pathsConfig.dashboard
            .organization(organization.slug)
            .agents.detail(agent.id),
          group: "agents",
        }))
      : [];
    const macros: PaletteEntry[] = macroTarget
      ? (macrosQuery.data?.macros ?? []).map((macro) => ({
          id: `macro:${macro.id}`,
          label: macro.name,
          href: "",
          group: "macros",
        }))
      : [];
    return [...pages, ...agents, ...macros];
  }, [
    menu,
    organization,
    agentsQuery.agents,
    macroTarget,
    macrosQuery.data,
    i18n,
    t,
  ]);

  const results = useMemo(
    () => filterPaletteEntries(entries, query),
    [entries, query],
  );
  const pages = results.filter((entry) => entry.group === "navigate");
  const agents = results.filter((entry) => entry.group === "agents");
  const macros = results.filter((entry) => entry.group === "macros");

  const run = (entry: PaletteEntry) => {
    toggle(false);
    if (!organization || !macroTarget) return;
    runMacro(entry.id.slice("macro:".length));
  };

  const go = (href: string) => {
    toggle(false);
    router.push(
      locale ? getPathname({ locale: locale as Locale, path: href }) : href,
    );
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        // The visible "Search" is the name (label-in-name); the longer
        // description is the tooltip and the shortcut is announced.
        title={t("shell.palette.open")}
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => toggle(true)}
        className={cn(
          "text-muted-foreground bg-muted/50 hover:bg-muted dark:hover:bg-muted max-lg:px-0 max-md:size-11 md:max-lg:size-9 lg:h-9 lg:w-64 lg:justify-start lg:gap-2 lg:px-3 dark:bg-transparent pointer-coarse:size-11",
        )}
      >
        <Icons.Search aria-hidden className="size-4 shrink-0" />
        <span className="text-sm max-lg:sr-only">{t("search")}</span>
        <kbd
          aria-hidden
          dir="ltr"
          className="bg-background text-3xs ms-auto hidden rounded border px-1.5 font-mono lg:inline"
        >
          {SHORTCUT_HINT}
        </kbd>
      </Button>

      <CommandDialog
        open={open}
        onOpenChange={toggle}
        title={t("shell.palette.title")}
        description={t("shell.palette.description")}
      >
        <Command shouldFilter={false} loop label={t("shell.palette.title")}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={t("shell.palette.placeholder")}
            aria-label={t("shell.palette.title")}
          />
          <CommandList>
            <CommandEmpty>{t("shell.palette.empty")}</CommandEmpty>
            {pages.length > 0 && (
              <CommandGroup heading={t("shell.palette.pages")}>
                {pages.map((entry) => (
                  <PaletteItem key={entry.id} entry={entry} onSelect={go} />
                ))}
              </CommandGroup>
            )}
            {organization && (agents.length > 0 || agentsQuery.isPending) && (
              <CommandGroup heading={t("agents")}>
                {agents.map((entry) => (
                  <PaletteItem key={entry.id} entry={entry} onSelect={go} />
                ))}
                {agentsQuery.isPending && hasOpened && (
                  <p
                    role="status"
                    className="text-muted-foreground px-2 py-1.5 text-sm"
                  >
                    {t("shell.palette.loadingAgents")}
                  </p>
                )}
              </CommandGroup>
            )}
            {macroTarget && (macros.length > 0 || macrosQuery.isPending) && (
              <CommandGroup heading={t("shell.palette.macros")}>
                {macros.map((entry) => (
                  <PaletteItem
                    key={entry.id}
                    entry={entry}
                    disabled={isMacroRunning}
                    onSelect={() => run(entry)}
                  />
                ))}
                {macrosQuery.isPending && hasOpened && (
                  <p
                    role="status"
                    className="text-muted-foreground px-2 py-1.5 text-sm"
                  >
                    {t("shell.palette.loadingMacros")}
                  </p>
                )}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
};

const PaletteItem = ({
  entry,
  disabled,
  onSelect,
}: {
  entry: PaletteEntry;
  disabled?: boolean;
  onSelect: (href: string) => void;
}) => (
  <CommandItem
    value={entry.id}
    disabled={disabled}
    onSelect={() => onSelect(entry.href)}
    className="min-h-11 md:min-h-9"
  >
    <span className="truncate">{entry.label}</span>
    {entry.hint && (
      <span className="text-muted-foreground ms-auto truncate text-xs">
        {entry.hint}
      </span>
    )}
  </CommandItem>
);
