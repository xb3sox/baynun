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
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";

import { FLOW_NAME_MAX_LENGTH } from "./flows";

const ID = "flow-editor";

/**
 * Back, the flow's name and switch, Undo and Save. On a phone Undo and the
 * map share one menu, so the steps start higher.
 */
export function FlowEditorBar({
  name,
  isOn,
  readOnly,
  pending,
  canUndo,
  canSave,
  onName,
  onToggle,
  onUndo,
  onMap,
  onSave,
  onBack,
}: {
  name: string;
  isOn: boolean;
  readOnly: boolean;
  pending: boolean;
  canUndo: boolean;
  canSave: boolean;
  onName: (name: string) => void;
  onToggle: (isOn: boolean) => void;
  onUndo: () => void;
  /** Phones only: opens the map. */
  onMap?: () => void;
  onSave: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-ms-2 max-md:size-11"
          aria-label={t("agents.flows.editor.back")}
          disabled={pending}
          onClick={onBack}
        >
          <Icons.ArrowLeft aria-hidden className="rtl:-scale-x-100" />
        </Button>
        {readOnly ? (
          <h2 className="font-heading truncate text-base font-semibold">
            <bdi dir="auto">{name}</bdi>
          </h2>
        ) : (
          <Input
            id={`${ID}-name`}
            dir="auto"
            aria-label={t("agents.flows.editor.nameLabel")}
            className="font-medium md:max-w-72"
            maxLength={FLOW_NAME_MAX_LENGTH}
            value={name}
            onChange={(event) => onName(event.target.value)}
          />
        )}
      </div>
      {readOnly && onMap ? (
        <Button type="button" variant="outline" size="sm" onClick={onMap}>
          {t("agents.flows.editor.map")}
        </Button>
      ) : null}
      {readOnly ? null : (
        <div className="flex items-center gap-2 max-md:w-full">
          <label
            htmlFor={`${ID}-enabled`}
            className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium max-md:me-auto"
          >
            <Switch
              id={`${ID}-enabled`}
              checked={isOn}
              aria-label={t("agents.flows.editor.enabledLabel")}
              onCheckedChange={onToggle}
            />
            {t(isOn ? "agents.flows.state.on" : "agents.flows.state.off")}
          </label>
          {onMap ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-11"
                    aria-label={t("common:ui.moreActions", {
                      name: name || t("agents.flows.untitled"),
                    })}
                  />
                }
              >
                <Icons.Ellipsis aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-44">
                <DropdownMenuItem onClick={onMap}>
                  {t("agents.flows.editor.map")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={pending || !canUndo}
                  onClick={onUndo}
                >
                  {t("agents.flows.editor.undo")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={pending || !canUndo}
              onClick={onUndo}
            >
              <Icons.Undo2 aria-hidden className="rtl:-scale-x-100" />
              {t("agents.flows.editor.undo")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={canSave ? "default" : "outline"}
            disabled={pending || !canSave}
            onClick={onSave}
          >
            {pending && <Spinner aria-hidden />}
            {pending ? t("agents.flows.saving") : t("agents.flows.editor.save")}
          </Button>
        </div>
      )}
    </div>
  );
}
