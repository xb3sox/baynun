"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { useBreakpoint } from "@workspace/ui-web";
import { ComboboxSelect } from "@workspace/ui-web/combobox";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { contacts } from "../lib/api";
import { useContactError } from "../lib/use-contact-error";
import { SegmentDialog } from "./segment-dialog";

import type { ContactSegment } from "../lib/types";

const EVERYONE = "everyone";
/** Past this many segments the picker gets a search line. */
const LONG_LIST = 8;

/** The open segment has rules that are not saved: what can be done with them. */
export interface SegmentEdit {
  readonly onUndo: () => void;
  readonly onSaveNew: () => void;
  /** Left out for members, who may not change a segment. */
  readonly onUpdate?: () => void;
  readonly canUpdate: boolean;
}

/** Which saved list is open. With one open, "..." beside it holds its actions. */
export function SegmentPicker({
  organizationId,
  segments,
  segment,
  edit,
  isAdmin,
  onOpen,
}: {
  organizationId: string;
  segments: readonly ContactSegment[];
  segment: ContactSegment | undefined;
  edit: SegmentEdit | undefined;
  isAdmin: boolean;
  onOpen: (segmentId: string | undefined) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const options = [
    { value: EVERYONE, label: t("contacts.segments.all") },
    ...[...segments]
      .sort((a, b) => a.name.localeCompare(b.name, i18n.language))
      .map(({ id, name }) => ({
        value: id,
        label:
          edit && id === segment?.id
            ? t("contacts.segments.edited", { name: isolate(name) })
            : name,
      })),
  ];
  const value = segment?.id ?? EVERYONE;
  const open = (next: string | null) =>
    onOpen(!next || next === EVERYONE ? undefined : next);

  return (
    <div className="flex items-center gap-1">
      {options.length > LONG_LIST ? (
        <ComboboxSelect
          id="contacts-segment"
          label={t("contacts.segments.label")}
          options={options}
          value={value}
          onChange={open}
          placeholder={t("contacts.segments.all")}
          searchLabel={t("contacts.segments.search")}
          emptyText={t("contacts.segments.none")}
          className="min-w-0 max-md:flex-1 md:w-48"
        />
      ) : (
        <Select items={options} value={value} onValueChange={open}>
          <SelectTrigger
            id="contacts-segment"
            aria-label={t("contacts.segments.label")}
            className="min-w-0 max-md:flex-1 md:max-w-60 md:min-w-40"
          >
            <SelectValue>
              {(picked: string) => (
                <bdi>
                  {options.find((option) => option.value === picked)?.label}
                </bdi>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start">
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                <bdi>{option.label}</bdi>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {segment ? (
        <SegmentMenu
          key={segment.id}
          organizationId={organizationId}
          segment={segment}
          edit={edit}
          isAdmin={isAdmin}
          onDeleted={() => onOpen(undefined)}
        />
      ) : null}
    </div>
  );
}

function SegmentMenu({
  organizationId,
  segment,
  edit,
  isAdmin,
  onDeleted,
}: {
  organizationId: string;
  segment: ContactSegment;
  edit: SegmentEdit | undefined;
  isAdmin: boolean;
  onDeleted: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const { activeOrganization } = useActiveOrganization();
  // Missions are for admins, as everywhere else.
  const missionHref =
    isAdmin && activeOrganization
      ? `${pathsConfig.dashboard.organization(activeOrganization.slug).newMission}?segment=${segment.id}`
      : undefined;
  // Wider screens have these as buttons beside the rules.
  const phoneEdit = useBreakpoint("md", "max") ? edit : undefined;
  const [dialog, setDialog] = useState<"rename" | "delete" | undefined>();
  const remove = useMutation({
    ...contacts.mutations.deleteSegment,
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async () => {
      toast.add({ title: t("contacts.segments.deleted"), type: "success" });
      onDeleted();
      await queryClient.invalidateQueries({
        queryKey: contacts.queries.segments(organizationId).queryKey,
      });
    },
  });

  return (
    <>
      <RowMenu name={segment.name}>
        {phoneEdit ? (
          <>
            {phoneEdit.onUpdate ? (
              <DropdownMenuItem
                disabled={!phoneEdit.canUpdate}
                onClick={phoneEdit.onUpdate}
              >
                <Icons.Check aria-hidden />
                {t("contacts.segments.update")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={phoneEdit.onSaveNew}>
              <Icons.Plus aria-hidden />
              {t("contacts.segments.saveNew")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={phoneEdit.onUndo}>
              <Icons.RotateCcw aria-hidden />
              {t("contacts.segments.undo")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {missionHref ? (
          <DropdownMenuItem render={<Link href={missionHref} />}>
            <Icons.Send aria-hidden />
            {t("contacts.segments.startMission")}
          </DropdownMenuItem>
        ) : null}
        {isAdmin ? (
          <DropdownMenuItem onClick={() => setDialog("rename")}>
            <Icons.Pencil aria-hidden />
            {t("contacts.segments.rename")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          variant="destructive"
          onClick={() => setDialog("delete")}
        >
          <Icons.Trash aria-hidden />
          {t("contacts.segments.delete")}
        </DropdownMenuItem>
      </RowMenu>
      <SegmentDialog
        organizationId={organizationId}
        segment={segment}
        open={dialog === "rename"}
        onOpenChange={(open) => setDialog(open ? "rename" : undefined)}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => {
          remove.reset();
          setDialog(open ? "delete" : undefined);
        }}
        title={t("contacts.segments.deleteTitle")}
        description={t("contacts.segments.deleteConfirm", {
          name: isolate(segment.name),
        })}
        confirmLabel={t("contacts.segments.delete")}
        destructive
        keepOpen
        pending={remove.isPending}
        error={remove.error ? contactError(remove.error) : null}
        onConfirm={() =>
          remove.mutate({ organizationId, segmentId: segment.id })
        }
      />
    </>
  );
}
