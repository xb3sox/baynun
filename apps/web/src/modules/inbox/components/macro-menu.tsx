"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { automation } from "../lib/automation-api";
import { useRunMacro } from "../lib/use-run-macro";

/**
 * Runs a saved macro (issue #479) on the open conversation: a submenu of the
 * conversation menu. Macros load the first time it opens; the same list is in the command palette.
 */
export function MacroMenu({
  organizationId,
  conversationId,
}: {
  organizationId: string;
  conversationId: string;
}) {
  const { t } = useTranslation("dashboard");
  const [opened, setOpened] = useState(false);
  const query = useQuery({
    ...automation.queries.macros(organizationId),
    enabled: opened,
  });
  const run = useRunMacro(organizationId);
  const macros = query.data?.macros ?? [];

  return (
    <DropdownMenuSub
      onOpenChange={(open) => {
        if (open) setOpened(true);
      }}
    >
      <DropdownMenuSubTrigger disabled={run.isPending}>
        <Icons.Zap aria-hidden />
        {t("automation.macros.run")}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-56">
        {query.isPending ? (
          <p
            role="status"
            className="text-muted-foreground px-2 py-1.5 text-sm"
          >
            {t("automation.macros.loading")}
          </p>
        ) : query.isError ? (
          <p role="alert" className="text-destructive px-2 py-1.5 text-sm">
            {t("automation.macros.loadError")}
          </p>
        ) : macros.length === 0 ? (
          <p className="text-muted-foreground px-2 py-1.5 text-sm">
            {t("automation.macros.emptyMenu")}
          </p>
        ) : (
          macros.map((macro) => (
            <DropdownMenuItem
              key={macro.id}
              disabled={run.isPending}
              onClick={() =>
                run.mutate({
                  organizationId,
                  macroId: macro.id,
                  conversationId,
                })
              }
            >
              <span dir="auto" className="truncate">
                {macro.name}
              </span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
