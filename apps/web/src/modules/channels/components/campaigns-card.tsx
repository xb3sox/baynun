"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { DatePicker } from "@workspace/ui-web/date-range-picker";
import { FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { RecordsApiError } from "~/modules/common/records/errors";
import {
  formatDateTime,
  fromZonedInputValue,
  joinInputValue,
  timeZoneLabel,
} from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { contacts } from "~/modules/contacts/lib/api";
import { inbox } from "~/modules/inbox/lib/api";
import { renderTemplatePreview } from "~/modules/inbox/lib/state";

import { channels } from "../lib/api";
import {
  buildCampaignBody,
  campaignErrorKey,
  campaignReasonKey,
  canCancelCampaign,
  EMPTY_CAMPAIGN_DRAFT,
  validateCampaignDraft,
} from "../lib/campaigns";
import { useChannelsErrorText } from "../lib/use-channels-error";

import type { Campaign, Connection } from "../lib/api";
import type {
  CampaignDraft,
  CampaignErrors,
  CampaignStatus,
} from "../lib/campaigns";

const STATUS_VARIANT = {
  scheduled: "secondary",
  running: "default",
  completed: "success",
  cancelled: "outline",
  failed: "destructive",
} as const satisfies Record<CampaignStatus, string>;

const STATS = [
  "recipients",
  "sent",
  "delivered",
  "read",
  "replied",
  "failed",
  "optedOut",
] as const;

/**
 * WhatsApp template campaigns (issue #531): an approved template sent to a
 * contact segment now or at a set time, paced per number by the worker,
 * skipping contacts who opted out; delivery, read and reply counts per
 * campaign. Replies land in the inbox like any other message.
 */
export function CampaignsCard({
  organizationId,
  connections,
}: {
  organizationId: string;
  connections: readonly Connection[];
}) {
  const { t } = useTranslation("dashboard");
  const [creating, setCreating] = useState(false);
  const query = useQuery(channels.queries.campaigns(organizationId));
  const campaigns = query.data?.campaigns ?? [];

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("channels.campaigns.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("channels.campaigns.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {creating ? (
          <CampaignForm
            organizationId={organizationId}
            connections={connections}
            onDone={() => setCreating(false)}
          />
        ) : (
          <div>
            <Button type="button" size="sm" onClick={() => setCreating(true)}>
              <Icons.Plus aria-hidden="true" />
              {t("channels.campaigns.new")}
            </Button>
          </div>
        )}

        {query.isPending ? (
          <Skeleton className="h-20 w-full" aria-hidden="true" />
        ) : query.isError ? (
          <LoadErrorRow
            title={t("channels.campaigns.loadError")}
            retryLabel={t("channels.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : campaigns.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.campaigns.empty")}
          </p>
        ) : (
          <ul
            aria-label={t("channels.campaigns.listLabel")}
            className="flex flex-col gap-2"
          >
            {campaigns.map((campaign) => (
              <CampaignRow
                key={campaign.id}
                organizationId={organizationId}
                campaign={campaign}
              />
            ))}
          </ul>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function useCampaignErrorText() {
  const { t } = useTranslation("dashboard");
  const generic = useChannelsErrorText();
  return (error: unknown) => {
    const key =
      error instanceof RecordsApiError
        ? campaignErrorKey({ status: error.status, code: error.code })
        : null;
    return key ? t(`channels.campaigns.errors.${key}`) : generic(error);
  };
}

function CampaignForm({
  organizationId,
  connections,
  onDone,
}: {
  organizationId: string;
  connections: readonly Connection[];
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useCampaignErrorText();
  const ids = useId();
  const id = (field: string) => `${ids}-${field}`;
  const usable = connections.filter((c) => c.status !== "disabled");
  const [draft, setDraft] = useState<CampaignDraft>(() => ({
    ...EMPTY_CAMPAIGN_DRAFT,
    connectionId: usable.length === 1 ? (usable[0]?.id ?? "") : "",
  }));
  const [when, setWhen] = useState({ date: "", time: "" });
  const [errors, setErrors] = useState<CampaignErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [timeZone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );

  const templatesQuery = useQuery({
    ...inbox.queries.templates(organizationId, draft.connectionId),
    enabled: !!draft.connectionId,
  });
  const segmentsQuery = useQuery(contacts.queries.segments(organizationId));
  const approved = (templatesQuery.data?.templates ?? []).filter(
    (tpl) => tpl.status === "approved",
  );
  const template = approved.find((tpl) => tpl.id === draft.templateId) ?? null;
  const variableCount = template?.variableCount ?? 0;
  const segments = segmentsQuery.data ?? [];

  const create = useMutation({
    ...channels.mutations.createCampaign,
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.campaigns(organizationId).queryKey,
      });
    },
  });

  const set = (patch: Partial<CampaignDraft>, field: keyof CampaignErrors) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const scheduledAt = draft.sendNow
      ? ""
      : (fromZonedInputValue(joinInputValue(when.date, when.time), timeZone) ??
        "");
    const next = { ...draft, scheduledAt };
    const found = validateCampaignDraft(next, variableCount);
    setErrors(found);
    const first = (
      [
        "name",
        "connectionId",
        "templateId",
        "parameters",
        "segmentId",
        "scheduledAt",
      ] as const
    ).find((field) => found[field]);
    if (first) {
      document
        .getElementById(id(first === "parameters" ? "parameter-0" : first))
        ?.focus();
      return;
    }
    create.mutate(
      { organizationId, body: buildCampaignBody(next, variableCount) },
      {
        onSuccess: () => {
          create.reset();
          toast.add({
            title: t(
              draft.sendNow
                ? "channels.campaigns.startedNow"
                : "channels.campaigns.scheduled",
            ),
            type: "success",
          });
          onDone();
        },
        onError: (error) => {
          setFormError(errorText(error));
          create.reset();
        },
      },
    );
  };

  const fieldError = (field: keyof CampaignErrors) => {
    const kind = errors[field];
    if (!kind) return null;
    return kind === "past"
      ? t("channels.campaigns.formErrors.scheduledAtPast")
      : t(`channels.campaigns.formErrors.${field}`);
  };
  const describedBy = (field: keyof CampaignErrors) =>
    errors[field] ? id(`${field}-error`) : undefined;
  const renderError = (field: keyof CampaignErrors) => {
    const text = fieldError(field);
    return text ? (
      <p
        id={id(`${field}-error`)}
        role="alert"
        className="text-destructive text-xs"
      >
        {text}
      </p>
    ) : null;
  };

  const connectionItems = usable.map((c) => ({
    value: c.id,
    label: c.displayPhoneNumber ?? c.phoneNumberId,
  }));
  const templateItems = approved.map((tpl) => ({
    value: tpl.id,
    label: `${tpl.name} (${tpl.languageCode})`,
  }));
  const segmentItems = segments.map((segment) => ({
    value: segment.id,
    label: segment.name,
  }));

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby={id("title")}
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <h3 id={id("title")} className="font-semibold">
        {t("channels.campaigns.formTitle")}
      </h3>
      {formError ? (
        <p role="alert" className="text-destructive text-sm">
          {formError}
        </p>
      ) : null}
      <Alert>
        <Icons.Info aria-hidden="true" />
        <AlertDescription>{t("channels.campaigns.rules")}</AlertDescription>
      </Alert>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id("name")}>
            {t("channels.campaigns.fields.name")}
          </Label>
          <Input
            id={id("name")}
            dir="auto"
            value={draft.name}
            maxLength={120}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={describedBy("name")}
            onChange={(event) => set({ name: event.target.value }, "name")}
          />
          {renderError("name")}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id("connectionId")}>
            {t("channels.campaigns.fields.number")}
          </Label>
          <Select
            items={connectionItems}
            value={draft.connectionId || null}
            onValueChange={(next) =>
              set(
                { connectionId: next ?? "", templateId: "", parameters: [] },
                "connectionId",
              )
            }
          >
            <SelectTrigger
              id={id("connectionId")}
              aria-invalid={errors.connectionId ? true : undefined}
              aria-describedby={describedBy("connectionId")}
            >
              <SelectValue
                placeholder={t("channels.campaigns.fields.numberPlaceholder")}
              />
            </SelectTrigger>
            <SelectContent align="start">
              {connectionItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  <bdi dir="ltr">{item.label}</bdi>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {renderError("connectionId")}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id("templateId")}>
            {t("channels.campaigns.fields.template")}
          </Label>
          {draft.connectionId && templatesQuery.isPending ? (
            <Skeleton className="h-9 w-full" />
          ) : (
            <Select
              items={templateItems}
              value={draft.templateId || null}
              onValueChange={(next) =>
                set({ templateId: next ?? "", parameters: [] }, "templateId")
              }
            >
              <SelectTrigger
                id={id("templateId")}
                disabled={!draft.connectionId}
                aria-invalid={errors.templateId ? true : undefined}
                aria-describedby={describedBy("templateId")}
              >
                <SelectValue
                  placeholder={t(
                    "channels.campaigns.fields.templatePlaceholder",
                  )}
                />
              </SelectTrigger>
              <SelectContent align="start">
                {approved.map((tpl) => (
                  <SelectItem key={tpl.id} value={tpl.id}>
                    <span dir="ltr">{tpl.name}</span>
                    <span className="text-muted-foreground" dir="ltr">
                      {tpl.languageCode}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {draft.connectionId &&
          templatesQuery.isSuccess &&
          approved.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              {t("channels.campaigns.fields.noTemplates")}
            </p>
          ) : null}
          {renderError("templateId")}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id("segmentId")}>
            {t("channels.campaigns.fields.segment")}
          </Label>
          {segmentsQuery.isPending ? (
            <Skeleton className="h-9 w-full" />
          ) : (
            <Select
              items={segmentItems}
              value={draft.segmentId || null}
              onValueChange={(next) =>
                set({ segmentId: next ?? "" }, "segmentId")
              }
            >
              <SelectTrigger
                id={id("segmentId")}
                aria-invalid={errors.segmentId ? true : undefined}
                aria-describedby={describedBy("segmentId")}
              >
                <SelectValue
                  placeholder={t(
                    "channels.campaigns.fields.segmentPlaceholder",
                  )}
                />
              </SelectTrigger>
              <SelectContent align="start">
                {segmentItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    <span dir="auto">{item.label}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {segmentsQuery.isSuccess && segments.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              {t("channels.campaigns.fields.noSegments")}
            </p>
          ) : null}
          {renderError("segmentId")}
        </div>
      </div>

      {template ? (
        <div className="flex flex-col gap-3">
          {Array.from({ length: variableCount }, (_, i) => (
            <div key={`${template.id}-${i}`} className="flex flex-col gap-1.5">
              <Label htmlFor={id(`parameter-${i}`)}>
                {t("inbox.template.variable", { n: i + 1 })}{" "}
                <span dir="ltr" className="text-muted-foreground">
                  {`{{${i + 1}}}`}
                </span>
              </Label>
              <Input
                id={id(`parameter-${i}`)}
                dir="auto"
                value={draft.parameters[i] ?? ""}
                maxLength={1024}
                aria-invalid={
                  errors.parameters && !(draft.parameters[i] ?? "").trim()
                    ? true
                    : undefined
                }
                aria-describedby={[id("preview"), describedBy("parameters")]
                  .filter(Boolean)
                  .join(" ")}
                onChange={(event) => {
                  const parameters = [...draft.parameters];
                  parameters[i] = event.target.value.replace(/[\n\r\t]/g, " ");
                  set({ parameters }, "parameters");
                }}
              />
            </div>
          ))}
          {renderError("parameters")}
          <div className="flex flex-col gap-1">
            <span className="text-muted-foreground text-xs">
              {t("inbox.template.preview")}
            </span>
            <p
              id={id("preview")}
              dir="auto"
              aria-live="polite"
              className="bg-muted rounded-md p-2 text-sm whitespace-pre-wrap"
            >
              {renderTemplatePreview(template.bodyText, draft.parameters)}
            </p>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <span id={id("when-label")} className="text-sm font-medium">
          {t("channels.campaigns.fields.when")}
        </span>
        <RadioGroup
          aria-labelledby={id("when-label")}
          value={draft.sendNow ? "now" : "later"}
          onValueChange={(next) =>
            set({ sendNow: next === "now" }, "scheduledAt")
          }
          className="flex flex-wrap gap-2"
        >
          {(["now", "later"] as const).map((option) => (
            <FieldLabel
              key={option}
              className="has-data-checked:border-primary has-data-checked:bg-primary/5 flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 py-2"
            >
              <RadioGroupItem
                value={option}
                aria-labelledby={id(`when-${option}`)}
              />
              <span id={id(`when-${option}`)}>
                {t(`channels.campaigns.fields.${option}`)}
              </span>
            </FieldLabel>
          ))}
        </RadioGroup>
        {draft.sendNow ? null : (
          <div
            role="group"
            aria-labelledby={id("when-label")}
            className="flex flex-col gap-2"
          >
            <div className="flex gap-2">
              <DatePicker
                id={id("scheduledAt")}
                value={when.date}
                onChange={(date) => {
                  setWhen((current) => ({ ...current, date }));
                  setErrors((current) => ({
                    ...current,
                    scheduledAt: undefined,
                  }));
                }}
                locale={i18n.language}
                label={t("channels.campaigns.fields.date")}
                placeholder={t("channels.campaigns.fields.datePlaceholder")}
                aria-invalid={errors.scheduledAt ? true : undefined}
                aria-describedby={[id("zone"), describedBy("scheduledAt")]
                  .filter(Boolean)
                  .join(" ")}
                className="min-w-0 flex-1"
              />
              <Input
                id={id("time")}
                type="time"
                value={when.time}
                aria-label={t("channels.campaigns.fields.time")}
                aria-invalid={errors.scheduledAt ? true : undefined}
                aria-describedby={id("zone")}
                onChange={(event) => {
                  const time = event.target.value;
                  setWhen((current) => ({ ...current, time }));
                  setErrors((current) => ({
                    ...current,
                    scheduledAt: undefined,
                  }));
                }}
                className="w-32 shrink-0"
              />
            </div>
            <p id={id("zone")} className="text-muted-foreground text-xs">
              {t("channels.campaigns.fields.timeZone", {
                zone: timeZoneLabel(timeZone, i18n.language),
              })}
            </p>
            {renderError("scheduledAt")}
          </div>
        )}
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={create.isPending}
          onClick={onDone}
        >
          {t("channels.cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={create.isPending}>
          {create.isPending ? <Spinner /> : null}
          {draft.sendNow
            ? t("channels.campaigns.sendNow")
            : t("channels.campaigns.schedule")}
        </Button>
      </div>
    </form>
  );
}

function CampaignRow({
  organizationId,
  campaign,
}: {
  organizationId: string;
  campaign: Campaign;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useCampaignErrorText();
  const cancel = useMutation({
    ...channels.mutations.cancelCampaign,
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.campaigns(organizationId).queryKey,
      });
    },
  });
  const status = campaign.status;
  const reason = campaignReasonKey(campaign.statusReason);
  const at =
    status === "scheduled"
      ? t("channels.campaigns.sendsAt", {
          time: formatDateTime(campaign.scheduledAt, i18n.language),
        })
      : campaign.startedAt
        ? t("channels.campaigns.startedAt", {
            time: formatDateTime(campaign.startedAt, i18n.language),
          })
        : null;

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span dir="auto" className="min-w-0 truncate font-medium">
              {campaign.name}
            </span>
            <Badge variant={STATUS_VARIANT[status]}>
              {t(`channels.campaigns.status.${status}`)}
            </Badge>
          </div>
          <p className="text-muted-foreground text-sm">
            <bdi dir="ltr">{campaign.templateName}</bdi>
            {" · "}
            {campaign.segmentName ? (
              <bdi dir="auto">{campaign.segmentName}</bdi>
            ) : (
              t("channels.campaigns.segmentDeleted")
            )}
            {at ? ` · ${at}` : null}
          </p>
          {reason ? (
            <p
              className={
                status === "failed"
                  ? "text-destructive text-sm"
                  : "text-muted-foreground text-sm"
              }
            >
              {t(`channels.campaigns.reasons.${reason}`)}
            </p>
          ) : null}
        </div>
        {canCancelCampaign(status) ? (
          <ConfirmDialog
            trigger={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={cancel.isPending}
                aria-label={t("channels.campaigns.cancelFor", {
                  name: campaign.name,
                })}
              >
                {t("channels.campaigns.cancel")}
              </Button>
            }
            title={t("channels.campaigns.cancelTitle")}
            description={t("channels.campaigns.cancelBody")}
            confirmLabel={t("channels.campaigns.cancel")}
            destructive
            pending={cancel.isPending}
            onConfirm={() =>
              cancel.mutate(
                { organizationId, campaignId: campaign.id },
                {
                  onSuccess: () =>
                    toast.add({
                      title: t("channels.campaigns.cancelled"),
                      type: "success",
                    }),
                  onError: (error) =>
                    toast.add({ title: errorText(error), type: "error" }),
                },
              )
            }
          />
        ) : null}
      </div>
      {status === "scheduled" ? null : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4 lg:grid-cols-7">
          {STATS.map((stat) => (
            <div key={stat} className="flex flex-col">
              <dt className="text-muted-foreground text-xs">
                {t(`channels.campaigns.stats.${stat}`)}
              </dt>
              <dd className="font-medium tabular-nums">
                {new Intl.NumberFormat(i18n.language, {
                  numberingSystem: "latn",
                }).format(campaign.stats[stat])}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}
