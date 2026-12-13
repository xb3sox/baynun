"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { WHATSAPP_EVENTS } from "@workspace/shared/constants";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { inbox } from "~/modules/inbox/lib/api";

import { channels } from "../lib/api";
import {
  canSaveEventDraft,
  eventDraftFrom,
  eventVariables,
  isEventDraftChanged,
  pickEventTemplate,
  setEventVariable,
  storeEventsWarningKey,
} from "../lib/events";
import { useChannelsErrorText } from "../lib/use-channels-error";

import type { EventTemplate } from "../lib/api";
import type { EventDraft } from "../lib/events";
import type {
  StoreEventsStatus,
  WhatsAppEvent,
} from "@workspace/shared/constants";

interface TemplateOption {
  id: string;
  name: string;
  languageCode: string;
  status: string;
  variableCount: number;
}

/**
 * Automatic messages (#532): per store or booking event, the approved
 * template this number sends, the event value for each variable, and an
 * on/off switch. Admins only (the sheet is shown to managers).
 */
export function EventTemplatesSection({
  organizationId,
  connectionId,
}: {
  organizationId: string;
  connectionId: string;
}) {
  const { t } = useTranslation("dashboard");
  const mappings = useQuery(
    channels.queries.eventTemplates(organizationId, connectionId),
  );
  const templates = useQuery(
    inbox.queries.templates(organizationId, connectionId),
  );
  const isPending = mappings.isPending || templates.isPending;
  const isError =
    (mappings.isError && !mappings.data) ||
    (templates.isError && !templates.data);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="manage-events">
      <div className="flex flex-col gap-1">
        <h3 id="manage-events" className="font-semibold">
          {t("channels.events.title")}
        </h3>
        <p className="text-muted-foreground text-sm">
          {t("channels.events.description")}
        </p>
      </div>
      {isPending ? (
        <div className="flex flex-col gap-2" aria-hidden="true">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : isError ? (
        <LoadErrorRow
          title={t("channels.events.loadError")}
          retryLabel={t("channels.retry")}
          onRetry={() => {
            void mappings.refetch();
            void templates.refetch();
          }}
        />
      ) : (templates.data?.templates.length ?? 0) === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("channels.events.noTemplates")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {WHATSAPP_EVENTS.map((event) => (
            <EventRow
              key={event}
              organizationId={organizationId}
              connectionId={connectionId}
              event={event}
              saved={mappings.data?.eventTemplates.find(
                (row) => row.event === event,
              )}
              templates={templates.data?.templates ?? []}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function EventRow({
  organizationId,
  connectionId,
  event,
  saved,
  templates,
}: {
  organizationId: string;
  connectionId: string;
  event: WhatsAppEvent;
  saved: EventTemplate | undefined;
  templates: readonly TemplateOption[];
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [draft, setDraft] = useState<EventDraft>(() => eventDraftFrom(saved));
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: channels.queries.eventTemplates(organizationId, connectionId)
        .queryKey,
    });
  const save = useMutation({
    ...channels.mutations.saveEventTemplate,
    onSettled: refresh,
  });
  const remove = useMutation({
    ...channels.mutations.removeEventTemplate,
    onSettled: refresh,
  });
  const busy = save.isPending || remove.isPending;

  const template = templates.find((row) => row.id === draft.templateId);
  const titleId = `event-${event}-title`;
  const changed = isEventDraftChanged(draft, saved);
  const canSave = canSaveEventDraft(event, draft, template?.variableCount);
  const valueItems = eventVariables(event).map((value) => ({
    value,
    label: t(`channels.events.variables.${value}`),
  }));
  const templateItems = templates.map((row) => ({
    value: row.id,
    label: `${row.name} · ${row.languageCode}`,
  }));

  // Saved, but a store event that will not arrive says why.
  const announce = (title: string, storeEvents: StoreEventsStatus | null) => {
    const warning = storeEventsWarningKey(storeEvents);
    toast.add(
      warning
        ? {
            title,
            description: t(`channels.events.${warning}`),
            type: "warning",
          }
        : { title, type: "success" },
    );
  };

  const submit = (enabled: boolean, done: string) =>
    save.mutate(
      {
        organizationId,
        connectionId,
        event,
        body: { ...draft, enabled },
      },
      {
        onSuccess: (data) => announce(done, data.storeEvents),
        onError: (error) =>
          toast.add({ title: errorText(error), type: "error" }),
      },
    );

  const toggle = (enabled: boolean) => {
    if (!saved) return;
    save.mutate(
      {
        organizationId,
        connectionId,
        event,
        body: {
          templateId: saved.templateId,
          variables: saved.variables,
          enabled,
        },
      },
      {
        onSuccess: (data) =>
          announce(
            enabled
              ? t("channels.events.turnedOn")
              : t("channels.events.turnedOff"),
            data.storeEvents,
          ),
        onError: (error) =>
          toast.add({ title: errorText(error), type: "error" }),
      },
    );
  };

  const unmap = () =>
    remove.mutate(
      { organizationId, connectionId, event },
      {
        onSuccess: () => {
          setDraft(eventDraftFrom(undefined));
          toast.add({ title: t("channels.events.removed"), type: "success" });
        },
        onError: (error) =>
          toast.add({ title: errorText(error), type: "error" }),
      },
    );

  return (
    <li
      className="flex flex-col gap-3 rounded-lg border p-3"
      aria-labelledby={titleId}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id={titleId} className="font-medium">
            {t(`channels.events.event.${event}.title`)}
          </span>
          <span className="text-muted-foreground text-xs">
            {t(`channels.events.event.${event}.hint`)}
          </span>
        </div>
        <Switch
          checked={saved?.enabled ?? false}
          disabled={!saved || busy}
          aria-label={t("channels.events.enabledFor", {
            event: t(`channels.events.event.${event}.title`),
          })}
          onCheckedChange={toggle}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`event-${event}-template`}>
          {t("channels.events.template")}
        </Label>
        <Select
          items={templateItems}
          value={draft.templateId || null}
          disabled={busy}
          onValueChange={(next) => {
            const picked = templates.find((row) => row.id === next);
            if (picked) {
              setDraft(
                pickEventTemplate(event, picked.id, picked.variableCount),
              );
            }
          }}
        >
          <SelectTrigger id={`event-${event}-template`} className="w-full">
            <SelectValue placeholder={t("channels.events.pickTemplate")} />
          </SelectTrigger>
          <SelectContent align="start">
            {templateItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <bdi dir="ltr">{item.label}</bdi>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {template && template.status !== "approved" ? (
          <p className="text-muted-foreground flex items-center gap-2 text-xs">
            <Badge variant="secondary">
              {t("channels.events.notApproved")}
            </Badge>
            {t("channels.events.notApprovedHint")}
          </p>
        ) : null}
      </div>

      {draft.variables.map((value, index) => (
        <div key={index} className="flex flex-col gap-1.5">
          <Label htmlFor={`event-${event}-var-${index}`}>
            {t("channels.events.variable", { n: index + 1 })}
          </Label>
          <Select
            items={valueItems}
            value={value || null}
            disabled={busy}
            onValueChange={(next) =>
              next && setDraft((prev) => setEventVariable(prev, index, next))
            }
          >
            <SelectTrigger
              id={`event-${event}-var-${index}`}
              className="w-full"
            >
              <SelectValue placeholder={t("channels.events.pickValue")} />
            </SelectTrigger>
            <SelectContent align="start">
              {valueItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ))}
      {template && draft.variables.length > valueItems.length ? (
        <p className="text-destructive text-xs" role="alert">
          {t("channels.events.tooManyVariables")}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !canSave || !changed}
          onClick={() =>
            submit(saved?.enabled ?? true, t("channels.events.saved"))
          }
        >
          {t("channels.events.save")}
        </Button>
        {saved ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={unmap}
          >
            {t("channels.events.remove")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
