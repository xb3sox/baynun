"use client";

import { useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { Switch } from "@workspace/ui-web/switch";

import { RowMenu } from "~/modules/common/records/row-menu";

import { TwoLines } from "../behaviour/two-lines";
import { useTriggerText } from "./use-step-text";

import type { SavedFlow } from "./flows";

/** Id of a flow's name, where the editor comes back to. */
export const flowRowId = (id: string) => `flow-${id}`;

/** The agent's flows: what starts each one, its size and its switch. */
export function FlowList({
  flows,
  canEdit,
  pending,
  onOpen,
  onToggle,
  onDelete,
}: {
  flows: SavedFlow[];
  canEdit: boolean;
  pending: boolean;
  onOpen: (flow: SavedFlow) => void;
  onToggle: (flow: SavedFlow, enabled: boolean) => void;
  onDelete: (flow: SavedFlow) => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const startsWhen = useTriggerText();

  return (
    <RecordList
      aria-label={t("agents.flows.title")}
      columns="minmax(0,1fr) minmax(0,1.2fr) 4rem 5rem"
      headers={[
        t("agents.flows.columns.name"),
        t("agents.flows.columns.starts"),
        t("agents.flows.columns.steps"),
        t("agents.flows.columns.on"),
      ]}
    >
      {flows.map((flow) => (
        <RecordRow key={flow.id}>
          <div className="min-w-0">
            <RecordLink
              // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the link writes the name into it
              render={<button type="button" id={flowRowId(flow.id)} />}
              aria-label={t("agents.flows.edit", { name: flow.name })}
              onClick={() => onOpen(flow)}
              className="overflow-visible"
            >
              <TwoLines>{flow.name}</TwoLines>
            </RecordLink>
          </div>
          <RecordCell
            label={t("agents.flows.columns.starts")}
            phone="below"
            className="flex max-md:text-[0.8125rem]"
          >
            <bdi className="truncate">{startsWhen(flow.trigger)}</bdi>
          </RecordCell>
          <RecordCell
            label={t("agents.flows.columns.steps")}
            className="tabular-nums"
          >
            {flow.nodes.length}
          </RecordCell>
          {canEdit ? (
            <RecordActions className="md:justify-between">
              <Switch
                checked={flow.enabled}
                aria-label={t("agents.flows.enabled", { name: flow.name })}
                onCheckedChange={(enabled) => {
                  if (!pending) onToggle(flow, enabled);
                }}
              />
              <RowMenu name={flow.name}>
                <DropdownMenuItem onClick={() => onOpen(flow)}>
                  <Icons.Pencil aria-hidden />
                  {t("common:edit")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => onDelete(flow)}
                >
                  <Icons.Trash aria-hidden />
                  {t("common:delete")}
                </DropdownMenuItem>
              </RowMenu>
            </RecordActions>
          ) : (
            <RecordCell phone="end">
              <StatusDot tone={flow.enabled ? "success" : "neutral"}>
                {t(`agents.flows.state.${flow.enabled ? "on" : "off"}`)}
              </StatusDot>
            </RecordCell>
          )}
        </RecordRow>
      ))}
    </RecordList>
  );
}
