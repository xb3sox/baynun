"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { FLOW_STEP_ICONS } from "./flow-step-icons";
import { FLOW_NODES_MAX, FLOW_PALETTE } from "./flows";

import type { PaletteNodeType } from "./flows";

/** The one "Add step" menu, on the canvas and above the phone's list. */
export function FlowAddStep({
  count,
  onAdd,
}: {
  count: number;
  onAdd: (type: PaletteNodeType) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="bg-card"
            disabled={count >= FLOW_NODES_MAX}
          />
        }
      >
        <Icons.Plus aria-hidden />
        {t("agents.flows.editor.paletteLabel")}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-52">
        {FLOW_PALETTE.map((type) => {
          const Icon = FLOW_STEP_ICONS[type];
          return (
            <DropdownMenuItem
              key={type}
              aria-label={t("agents.flows.editor.add", {
                type: t(`agents.flows.nodes.${type}`),
              })}
              onClick={() => onAdd(type)}
            >
              <Icon aria-hidden />
              {t(`agents.flows.nodes.${type}`)}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
