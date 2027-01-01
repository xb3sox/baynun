"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { ListToolbar } from "~/modules/common/records/list-toolbar";

import { contacts } from "../lib/api";
import {
  cleanFilter,
  CONTACT_CHANNELS,
  isEmptyFilter,
  MAX_LABELS,
  needsValue,
} from "../lib/state";
import { useContactError } from "../lib/use-contact-error";
import { FieldConditions, useFieldLabel } from "./field-conditions";
import { SegmentDialog } from "./segment-dialog";
import { SegmentPicker } from "./segment-picker";

import type { ContactFilter } from "../lib/state";
import type { ContactFieldDef, ContactSegment } from "../lib/types";
import type { useContactList } from "../lib/use-contact-list";
import type { SegmentEdit } from "./segment-picker";
import type {
  FilterGroup,
  FilterValue,
} from "~/modules/common/records/list-toolbar";

interface ContactsToolbarProps {
  organizationId: string;
  isAdmin: boolean;
  list: ReturnType<typeof useContactList>;
  /** Undefined when they did not load. */
  segments: readonly ContactSegment[] | undefined;
  onReloadSegments: () => void;
  fields: readonly ContactFieldDef[];
  labels: readonly { id: string; name: string }[] | undefined;
  /** Closes the Filter menu: "Show 14 contacts". */
  doneLabel: string | undefined;
  /** The "Save as segment" window. */
  isSaving: boolean;
  onSavingChange: (isSaving: boolean) => void;
}

/** Saved list, search and filters of Contacts, and what is on as chips. */
export function ContactsToolbar({
  organizationId,
  isAdmin,
  list,
  segments,
  onReloadSegments,
  fields,
  labels,
  doneLabel,
  isSaving,
  onSavingChange,
}: ContactsToolbarProps) {
  const { t } = useTranslation(["dashboard", "common"]);
  const labelOf = useFieldLabel(fields);
  const { filter, change, open, segment, segmentId, isEdited } = list;
  const conditions = filter.fields ?? [];
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const update = useMutation({
    ...contacts.mutations.updateSegment,
    onSuccess: async () => {
      // The same segment now asks for other contacts.
      await queryClient.invalidateQueries({
        queryKey: contacts.key(organizationId),
      });
      list.undo();
      toast.add({ title: t("contacts.segments.updated"), type: "success" });
    },
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
  });
  const edit: SegmentEdit | undefined =
    segment && isEdited
      ? {
          onUndo: list.undo,
          onSaveNew: () => onSavingChange(true),
          onUpdate: isAdmin
            ? () =>
                update.mutate({
                  organizationId,
                  segmentId: segment.id,
                  patch: { filter: cleanFilter(filter) },
                })
            : undefined,
          canUpdate: !update.isPending && !isEmptyFilter(filter),
        }
      : undefined;

  const groups: FilterGroup[] = [
    {
      key: "channel",
      label: t("contacts.filters.channel"),
      anyLabel: t("contacts.filters.anyChannel"),
      searchLabel: t("contacts.filters.searchChannels"),
      emptyText: t("common:ui.noMatches"),
      options: CONTACT_CHANNELS.map((channel) => ({
        value: channel,
        label: t(`inbox.channels.${channel}`),
      })),
    },
    {
      key: "label",
      label: t("contacts.filters.labelFilter"),
      anyLabel: t("contacts.filters.anyLabel"),
      multiple: true,
      searchLabel: t("contacts.filters.searchLabels"),
      emptyText: t("common:ui.noMatches"),
      options: withMissing(
        labels,
        filter.labelIds,
        t("contacts.filters.missingLabel"),
      ),
    },
    {
      key: "whatsapp",
      label: t("contacts.filters.whatsapp"),
      anyLabel: t("contacts.filters.anyConsent"),
      options: [
        { value: "out", label: t("contacts.filters.optedOut") },
        { value: "in", label: t("contacts.filters.notOptedOut") },
      ],
    },
  ].filter(({ options }) => options.length > 0);

  const chips = conditions.map(({ key, op, value = "" }, index) => {
    const condition =
      op === "eq"
        ? value
        : [
            t(`contacts.filters.ops.${op}`),
            ...(needsValue(op) ? [value] : []),
          ].join(" ");
    return {
      key: `field-${index}`,
      label: `${labelOf(key)}: ${condition}`,
      onRemove: () =>
        change({ fields: conditions.filter((_, at) => at !== index) }),
    };
  });
  const value = toFilterValue(filter);
  const rules = [
    ...(filter.q ? [`${t("common:search")}: ${filter.q}`] : []),
    ...groups.flatMap((group) =>
      (value[group.key] ?? []).map(
        (picked) =>
          `${group.label}: ${group.options.find((option) => option.value === picked)?.label ?? picked}`,
      ),
    ),
    ...chips.map(({ label }) => label),
  ];

  return (
    <>
      <ListToolbar
        views={
          segments ? (
            segments.length > 0 ? (
              <SegmentPicker
                organizationId={organizationId}
                segments={segments}
                segment={segment}
                edit={edit}
                isAdmin={isAdmin}
                onOpen={open}
              />
            ) : null
          ) : (
            <Button variant="outline" onClick={onReloadSegments}>
              <Icons.RotateCcw aria-hidden />
              {t("contacts.segments.reload")}
            </Button>
          )
        }
        search={{
          value: filter.q ?? "",
          onChange: (q) => change({ q }, { isTyping: true }),
          label: t("contacts.searchLabel"),
          placeholder: t("contacts.searchPlaceholder"),
          maxLength: 120,
        }}
        groups={groups}
        filters={value}
        onFiltersChange={(next) => change(fromFilterValue(next))}
        extraFilters={
          <FieldConditions
            fields={fields}
            value={conditions}
            onChange={(next, options) => change({ fields: next }, options)}
          />
        }
        extraApplied={chips}
        doneLabel={doneLabel}
        // A segment without its rules is every contact, so that is what opens.
        onClear={() =>
          segmentId
            ? open(undefined)
            : change({ ...fromFilterValue({}), fields: [] })
        }
      >
        {edit ? (
          <EditedSegment {...edit} />
        ) : !segmentId && !isEmptyFilter(filter) ? (
          <Button variant="outline" onClick={() => onSavingChange(true)}>
            {t("contacts.segments.save")}
          </Button>
        ) : null}
      </ListToolbar>
      <SegmentDialog
        organizationId={organizationId}
        filter={cleanFilter(filter)}
        rules={rules}
        open={isSaving}
        onOpenChange={onSavingChange}
        onSaved={open}
      />
    </>
  );
}

/** The open segment was changed: keep the change, copy it, or drop it. */
function EditedSegment({
  onUndo,
  onSaveNew,
  onUpdate,
  canUpdate,
}: SegmentEdit) {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <Button variant="ghost" onClick={onUndo}>
        {t("contacts.segments.undo")}
      </Button>
      <Button variant="outline" onClick={onSaveNew}>
        {t("contacts.segments.saveNew")}
      </Button>
      {onUpdate ? (
        <Button variant="outline" disabled={!canUpdate} onClick={onUpdate}>
          {t("contacts.segments.update")}
        </Button>
      ) : null}
    </>
  );
}

const toFilterValue = (filter: ContactFilter): FilterValue => ({
  ...(filter.channel ? { channel: [filter.channel] } : {}),
  ...(filter.labelIds?.length ? { label: filter.labelIds } : {}),
  ...(filter.whatsappOptedOut === undefined
    ? {}
    : { whatsapp: [filter.whatsappOptedOut ? "out" : "in"] }),
});

const fromFilterValue = (value: FilterValue) => ({
  channel: CONTACT_CHANNELS.find((channel) => channel === value.channel?.[0]),
  labelIds: value.label?.slice(0, MAX_LABELS),
  whatsappOptedOut: value.whatsapp ? value.whatsapp[0] === "out" : undefined,
});

/** A label deleted since stays a choice, so its rule can be seen and removed. */
function withMissing(
  labels: ContactsToolbarProps["labels"],
  picked: readonly string[] = [],
  missingLabel: string,
) {
  const known = (labels ?? []).map(({ id, name }) => ({
    value: id,
    label: name,
  }));
  if (!labels) return known;
  return [
    ...known,
    ...picked
      .filter((id) => !labels.some((label) => label.id === id))
      .map((id) => ({ value: id, label: missingLabel })),
  ];
}
