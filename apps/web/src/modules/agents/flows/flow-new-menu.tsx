"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { FLOW_TEMPLATES } from "./flow-templates";

/** "New flow": blank, or from one of the three starters. */
export function FlowNewMenu({
  id,
  variant,
  disabled,
  onPick,
}: {
  id: string;
  variant: "default" | "outline";
  disabled: boolean;
  /** "new" for a blank flow, else the template's name. */
  onPick: (start: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            id={id}
            type="button"
            size="sm"
            variant={variant}
            disabled={disabled}
          />
        }
      >
        <Icons.Plus aria-hidden />
        {t("agents.flows.newMenu")}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-52">
        <DropdownMenuItem onClick={() => onPick("new")}>
          {t("agents.flows.new")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {t("agents.flows.templatesTitle")}
          </DropdownMenuLabel>
          {FLOW_TEMPLATES.map((kind) => (
            <DropdownMenuItem
              key={kind}
              aria-label={`${t("agents.flows.useTemplate")}: ${t(`agents.flows.templates.${kind}.title`)}`}
              onClick={() => onPick(kind)}
            >
              {t(`agents.flows.templates.${kind}.title`)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
