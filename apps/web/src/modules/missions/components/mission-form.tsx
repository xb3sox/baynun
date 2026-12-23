"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Card } from "@workspace/ui-web/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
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
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { channels } from "~/modules/channels/lib/api";
import { timeZoneIds, timeZoneLabel } from "~/modules/common/records/format";
import { contacts } from "~/modules/contacts/lib/api";
import { inbox } from "~/modules/inbox/lib/api";
import { renderTemplatePreview } from "~/modules/inbox/lib/state";

import { missions } from "../lib/api";
import {
  buildMissionBody,
  EMPTY_MISSION_DRAFT,
  isValidTimeZone,
  MAX_OPENING_CHARS,
  MISSION_APPROVALS,
  MISSION_CHANNELS,
  MISSION_FIELDS,
  validateMissionDraft,
} from "../lib/missions";
import { useMissionErrorText } from "../lib/use-mission-error";

import type { MissionBody, MissionDraft, MissionErrors } from "../lib/missions";

type ErrorField = keyof MissionErrors;

/** Which control each error field focuses. */
const FOCUS_TARGET: Partial<Record<ErrorField, string>> = {
  parameters: "parameter-0",
  quietHours: "quietStart",
};

/** The `missions.formErrors.*` message for each field's error. */
const ERROR_KEY = {
  name: "name",
  goal: "goal",
  connectionId: "connectionId",
  templateId: "templateId",
  channelId: "channelId",
  message: "message",
  segmentId: "segmentId",
  parameters: "parameters",
  maxAttempts: "maxAttemptsRange",
  followUpAfterHours: "followUpAfterHoursRange",
  quietHours: "quietHoursRange",
  timezone: "timezoneRange",
} as const satisfies Record<ErrorField, string>;

/** Defines a mission (API `createMissionSchema`) and starts it. */
export function MissionForm({
  organizationId,
  onDone,
}: {
  organizationId: string;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useMissionErrorText("create");
  const ids = useId();
  const id = (field: string) => `${ids}-${field}`;

  const connectionsQuery = useQuery(
    channels.queries.connections(organizationId),
  );
  const usable = (connectionsQuery.data?.connections ?? []).filter(
    (c) => c.status !== "disabled",
  );
  const [draft, setDraft] = useState<MissionDraft>(() => {
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      ...EMPTY_MISSION_DRAFT,
      timezone: isValidTimeZone(browserZone)
        ? browserZone
        : EMPTY_MISSION_DRAFT.timezone,
    };
  });
  const [review, setReview] = useState<{
    body: MissionBody;
    segment: string;
    revision: string;
    source: string;
    opening: string;
    templateName?: string;
  } | null>(null);
  const [errors, setErrors] = useState<MissionErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const connectionId =
    draft.connectionId || (usable.length === 1 ? (usable[0]?.id ?? "") : "");
  const isWhatsApp = draft.channel === "whatsapp";

  // Telegram: the workspace's bots; Messenger and Instagram: its Pages.
  const botsQuery = useQuery({
    ...channels.queries.telegramBots(organizationId),
    enabled: draft.channel === "telegram",
  });
  const pagesQuery = useQuery({
    ...channels.queries.metaPages(organizationId),
    enabled: draft.channel === "messenger" || draft.channel === "instagram",
  });
  const targetQuery = draft.channel === "telegram" ? botsQuery : pagesQuery;
  const targetItems =
    draft.channel === "telegram"
      ? (botsQuery.data?.bots ?? [])
          .filter((bot) => bot.status !== "disabled")
          .map((bot) => ({
            value: bot.id,
            label: bot.botUsername ? `@${bot.botUsername}` : bot.botId,
          }))
      : (pagesQuery.data?.pages ?? [])
          .filter(
            (page) =>
              page.status !== "disabled" &&
              (draft.channel !== "instagram" || page.instagramAccountId),
          )
          .map((page) => ({
            value: page.id,
            label:
              draft.channel === "instagram" && page.instagramUsername
                ? `@${page.instagramUsername}`
                : (page.pageName ?? page.pageId),
          }));
  const channelItems = MISSION_CHANNELS.map((channel) => ({
    value: channel,
    label: t(`missions.fields.channelOptions.${channel}`),
  }));

  const templatesQuery = useQuery({
    ...inbox.queries.templates(organizationId, connectionId),
    enabled: isWhatsApp && !!connectionId,
  });
  const segmentsQuery = useQuery(contacts.queries.segments(organizationId));
  const approved = (templatesQuery.data?.templates ?? []).filter(
    (tpl) => tpl.status === "approved",
  );
  const template = approved.find((tpl) => tpl.id === draft.templateId) ?? null;
  const variableCount = template?.variableCount ?? 0;
  const segments = segmentsQuery.data ?? [];

  const zones = useMemo(
    () =>
      timeZoneIds(draft.timezone).map((zone) => ({
        value: zone,
        label: timeZoneLabel(zone, i18n.language),
      })),
    [draft.timezone, i18n.language],
  );

  const create = useMutation({
    ...missions.mutations.create,
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: missions.queries.all(organizationId),
      });
    },
  });

  const set = (patch: Partial<MissionDraft>, field: ErrorField) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const next = {
      ...draft,
      connectionId: isWhatsApp ? connectionId : "",
      channelId:
        draft.channelId ||
        (!isWhatsApp && targetItems.length === 1
          ? (targetItems[0]?.value ?? "")
          : ""),
    };
    const found = validateMissionDraft(next, variableCount);
    setErrors(found);
    const first = MISSION_FIELDS.find((field) => found[field]);
    if (first) {
      document.getElementById(id(FOCUS_TARGET[first] ?? first))?.focus();
      return;
    }
    const target = isWhatsApp
      ? connectionItems.find((item) => item.value === next.connectionId)
      : targetItems.find((item) => item.value === next.channelId);
    const segment = segments.find((item) => item.id === next.segmentId);
    if (!segment || !target || (isWhatsApp && !template)) {
      setFormError(t("missions.review.outdated"));
      return;
    }
    setFormError(null);
    const body = buildMissionBody(next, variableCount);
    setReview({
      body,
      segment: segment.name,
      revision: segment.updatedAt,
      source: target.label,
      templateName: isWhatsApp ? template?.name : undefined,
      opening:
        isWhatsApp && template
          ? renderTemplatePreview(template.bodyText, body.parameters ?? [])
          : (body.message ?? ""),
    });
  };

  const start = () => {
    if (!review || create.isPending || stale) return;
    create.mutate(
      { organizationId, body: review.body },
      {
        onSuccess: () => {
          setReview(null);
          create.reset();
          toast.add({ title: t("missions.started"), type: "success" });
          onDone();
        },
        onError: (error) => {
          setFormError(errorText(error));
          create.reset();
        },
      },
    );
  };

  const describedBy = (field: ErrorField, ...extra: string[]) =>
    [...extra, errors[field] ? id(`${field}-error`) : null]
      .filter(Boolean)
      .join(" ") || undefined;
  const renderError = (field: ErrorField) => {
    const kind = errors[field];
    if (!kind) return null;
    const key = kind === "tooShort" ? "goalTooShort" : ERROR_KEY[field];
    return (
      <p
        id={id(`${field}-error`)}
        role="alert"
        className="text-destructive text-xs"
      >
        {t(`missions.formErrors.${key}`)}
      </p>
    );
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

  const stale =
    !!review &&
    (!segments.some(
      (item) =>
        item.id === review.body.segmentId && item.updatedAt === review.revision,
    ) ||
      (review.body.channel === "whatsapp"
        ? !connectionItems.some(
            (item) =>
              item.value === review.body.connectionId &&
              item.label === review.source,
          ) ||
          !template ||
          template.id !== review.body.templateId ||
          template.name !== review.templateName ||
          renderTemplatePreview(
            template.bodyText,
            review.body.parameters ?? [],
          ) !== review.opening
        : !targetItems.some(
            (item) =>
              item.value === review.body.channelId &&
              item.label === review.source,
          )));

  const numberField = (
    field: "maxAttempts" | "followUpAfterHours",
    min: number,
    max: number,
  ) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id(field)}>{t(`missions.fields.${field}`)}</Label>
      <Input
        id={id(field)}
        type="number"
        inputMode="numeric"
        dir="ltr"
        min={min}
        max={max}
        step={1}
        value={draft[field]}
        aria-invalid={errors[field] ? true : undefined}
        aria-describedby={describedBy(field, id(`${field}-hint`))}
        onChange={(event) => set({ [field]: event.target.value }, field)}
      />
      <p id={id(`${field}-hint`)} className="text-muted-foreground text-xs">
        {t(`missions.fields.${field}Hint`)}
      </p>
      {renderError(field)}
    </div>
  );

  return (
    <Card className="p-4">
      <form
        onSubmit={submit}
        noValidate
        aria-labelledby={id("title")}
        className="flex flex-col gap-4"
      >
        <h2 id={id("title")} className="font-semibold">
          {t("missions.formTitle")}
        </h2>
        {formError && !review ? (
          <p role="alert" className="text-destructive text-sm">
            {formError}
          </p>
        ) : null}
        <Alert>
          <Icons.Info aria-hidden="true" />
          <AlertDescription>{t("missions.rules")}</AlertDescription>
        </Alert>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={id("name")}>{t("missions.fields.name")}</Label>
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

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor={id("goal")}>{t("missions.fields.goal")}</Label>
            <Textarea
              id={id("goal")}
              dir="auto"
              rows={2}
              value={draft.goal}
              maxLength={500}
              placeholder={t("missions.fields.goalPlaceholder")}
              aria-invalid={errors.goal ? true : undefined}
              aria-describedby={describedBy("goal")}
              onChange={(event) => set({ goal: event.target.value }, "goal")}
            />
            {renderError("goal")}
          </div>

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor={id("channel")}>
              {t("missions.fields.channel")}
            </Label>
            <Select
              items={channelItems}
              value={draft.channel}
              onValueChange={(next) => {
                const channel = MISSION_CHANNELS.find((c) => c === next);
                if (!channel) return;
                setDraft((current) => ({ ...current, channel, channelId: "" }));
                setErrors({});
                setFormError(null);
              }}
            >
              <SelectTrigger id={id("channel")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {channelItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {isWhatsApp ? (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={id("connectionId")}>
                  {t("missions.fields.number")}
                </Label>
                {connectionsQuery.isPending ? (
                  <Skeleton className="h-9 w-full" />
                ) : (
                  <Select
                    items={connectionItems}
                    value={connectionId || null}
                    onValueChange={(next) =>
                      set(
                        {
                          connectionId: next ?? "",
                          templateId: "",
                          parameters: [],
                        },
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
                        placeholder={t("missions.fields.numberPlaceholder")}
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
                )}
                {connectionsQuery.isSuccess && usable.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {t("missions.fields.noNumbers")}
                  </p>
                ) : null}
                {renderError("connectionId")}
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={id("templateId")}>
                  {t("missions.fields.template")}
                </Label>
                {connectionId && templatesQuery.isPending ? (
                  <Skeleton className="h-9 w-full" />
                ) : (
                  <Select
                    items={templateItems}
                    value={draft.templateId || null}
                    onValueChange={(next) =>
                      set(
                        { templateId: next ?? "", parameters: [] },
                        "templateId",
                      )
                    }
                  >
                    <SelectTrigger
                      id={id("templateId")}
                      disabled={!connectionId}
                      aria-invalid={errors.templateId ? true : undefined}
                      aria-describedby={describedBy("templateId")}
                    >
                      <SelectValue
                        placeholder={t("missions.fields.templatePlaceholder")}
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
                {connectionId &&
                templatesQuery.isSuccess &&
                approved.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {t("missions.fields.noTemplates")}
                  </p>
                ) : null}
                {renderError("templateId")}
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={id("channelId")}>
                  {t(
                    draft.channel === "telegram"
                      ? "missions.fields.bot"
                      : "missions.fields.page",
                  )}
                </Label>
                {targetQuery.isPending ? (
                  <Skeleton className="h-9 w-full" />
                ) : (
                  <Select
                    items={targetItems}
                    value={
                      draft.channelId ||
                      (targetItems.length === 1
                        ? (targetItems[0]?.value ?? null)
                        : null)
                    }
                    onValueChange={(next) =>
                      set({ channelId: next ?? "" }, "channelId")
                    }
                  >
                    <SelectTrigger
                      id={id("channelId")}
                      aria-invalid={errors.channelId ? true : undefined}
                      aria-describedby={describedBy("channelId")}
                    >
                      <SelectValue
                        placeholder={t(
                          draft.channel === "telegram"
                            ? "missions.fields.botPlaceholder"
                            : "missions.fields.pagePlaceholder",
                        )}
                      />
                    </SelectTrigger>
                    <SelectContent align="start">
                      {targetItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          <bdi dir="auto">{item.label}</bdi>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {targetQuery.isSuccess && targetItems.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {t(
                      draft.channel === "telegram"
                        ? "missions.fields.noBots"
                        : draft.channel === "instagram"
                          ? "missions.fields.noInstagramPages"
                          : "missions.fields.noPages",
                    )}
                  </p>
                ) : null}
                {renderError("channelId")}
              </div>

              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor={id("message")}>
                  {t("missions.fields.message")}
                </Label>
                <Textarea
                  id={id("message")}
                  dir="auto"
                  rows={3}
                  value={draft.message}
                  maxLength={MAX_OPENING_CHARS}
                  aria-invalid={errors.message ? true : undefined}
                  aria-describedby={describedBy("message", id("message-hint"))}
                  onChange={(event) =>
                    set({ message: event.target.value }, "message")
                  }
                />
                <p
                  id={id("message-hint")}
                  className="text-muted-foreground text-xs"
                >
                  {t("missions.fields.messageHint")}
                </p>
                {renderError("message")}
              </div>
            </>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={id("segmentId")}>
              {t("missions.fields.segment")}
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
                    placeholder={t("missions.fields.segmentPlaceholder")}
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
                {t("missions.fields.noSegments")}
              </p>
            ) : null}
            {renderError("segmentId")}
          </div>
        </div>

        {isWhatsApp && template ? (
          <div className="flex flex-col gap-3">
            {Array.from({ length: variableCount }, (_, i) => (
              <div
                key={`${template.id}-${i}`}
                className="flex flex-col gap-1.5"
              >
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
                  aria-describedby={describedBy("parameters", id("preview"))}
                  onChange={(event) => {
                    const parameters = [...draft.parameters];
                    parameters[i] = event.target.value.replace(
                      /[\n\r\t]/g,
                      " ",
                    );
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

        <div className="grid gap-4 sm:grid-cols-2">
          {numberField("maxAttempts", 1, 10)}
          {numberField("followUpAfterHours", 1, 720)}

          <div
            role="group"
            aria-labelledby={id("quiet-label")}
            className="flex flex-col gap-1.5"
          >
            <span id={id("quiet-label")} className="text-sm font-medium">
              {t("missions.fields.quietHours")}
            </span>
            <div className="flex items-center gap-2">
              {(["quietStart", "quietEnd"] as const).map((field) => (
                <Input
                  key={field}
                  id={id(field)}
                  type="number"
                  inputMode="numeric"
                  dir="ltr"
                  min={0}
                  max={23}
                  step={1}
                  value={draft[field]}
                  aria-label={t(`missions.fields.${field}`)}
                  aria-invalid={errors.quietHours ? true : undefined}
                  aria-describedby={describedBy("quietHours", id("quiet-hint"))}
                  onChange={(event) =>
                    set({ [field]: event.target.value }, "quietHours")
                  }
                  className="w-24"
                />
              ))}
            </div>
            <p id={id("quiet-hint")} className="text-muted-foreground text-xs">
              {t("missions.fields.quietHoursHint")}
            </p>
            {renderError("quietHours")}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={id("timezone")}>
              {t("missions.fields.timezone")}
            </Label>
            <Select
              items={zones}
              value={draft.timezone}
              onValueChange={(next) => {
                if (next) set({ timezone: next }, "timezone");
              }}
            >
              <SelectTrigger
                id={id("timezone")}
                aria-invalid={errors.timezone ? true : undefined}
                aria-describedby={describedBy("timezone")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {zones.map((zone) => (
                  <SelectItem key={zone.value} value={zone.value}>
                    <bdi>{zone.label}</bdi>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {renderError("timezone")}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span id={id("approval-label")} className="text-sm font-medium">
            {t("missions.fields.approval")}
          </span>
          <RadioGroup
            aria-labelledby={id("approval-label")}
            value={draft.approval}
            onValueChange={(next) => {
              const approval = MISSION_APPROVALS.find((a) => a === next);
              if (approval) {
                setDraft((current) => ({ ...current, approval }));
              }
            }}
            className="flex flex-col gap-2"
          >
            {MISSION_APPROVALS.map((option) => (
              <FieldLabel
                key={option}
                className="has-data-checked:border-primary has-data-checked:bg-primary/5 flex min-h-10 cursor-pointer items-start gap-2 rounded-md border px-3 py-2"
              >
                <RadioGroupItem
                  value={option}
                  aria-labelledby={id(`approval-${option}`)}
                  aria-describedby={id(`approval-${option}-hint`)}
                />
                <span className="flex flex-col gap-0.5">
                  <span id={id(`approval-${option}`)}>
                    {t(`missions.approval.${option}`)}
                  </span>
                  <span
                    id={id(`approval-${option}-hint`)}
                    className="text-muted-foreground text-xs font-normal"
                  >
                    {!isWhatsApp && option === "ai_drafts"
                      ? t("missions.review.autoFirst")
                      : !isWhatsApp && option === "all"
                        ? t("missions.review.all")
                        : t(`missions.approvalHint.${option}`)}
                  </span>
                </span>
              </FieldLabel>
            ))}
          </RadioGroup>
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={create.isPending}
            onClick={onDone}
          >
            {t("records.cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={create.isPending}>
            {create.isPending ? <Spinner /> : null}
            {t("missions.review.title")}
          </Button>
        </div>
      </form>
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open && !create.isPending) {
            setReview(null);
            setFormError(null);
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="max-h-[90dvh] overflow-y-auto wrap-anywhere"
        >
          <DialogHeader>
            <DialogTitle>
              {t("missions.review.title")} · <bdi>{review?.body.name}</bdi>
            </DialogTitle>
            <DialogDescription>
              {t("missions.review.exclusions")}
            </DialogDescription>
          </DialogHeader>
          {review && (
            <>
              <dl className="grid gap-3 text-sm">
                <div>
                  <dt className="text-muted-foreground">
                    {t("missions.fields.channel")}
                  </dt>
                  <dd>
                    {t(`missions.fields.channelOptions.${review.body.channel}`)}{" "}
                    · <bdi dir="auto">{review.source}</bdi>
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {t("missions.fields.segment")}
                  </dt>
                  <dd dir="auto">{review.segment}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {t("missions.fields.message")}{" "}
                    {review.templateName && <bdi>{review.templateName}</bdi>}
                  </dt>
                  <dd
                    dir="auto"
                    className="bg-muted rounded-lg p-3 whitespace-pre-wrap"
                  >
                    {review.opening}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {t("missions.fields.approval")}
                  </dt>
                  <dd className="font-medium">
                    {t(`missions.approval.${review.body.approval}`)}
                  </dd>
                  <dd>
                    {review.body.approval === "all"
                      ? t("missions.review.all")
                      : review.body.approval === "ai_drafts"
                        ? t("missions.review.autoFirst")
                        : t("missions.approvalHint.none")}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-muted-foreground">
                    {t("missions.fields.maxAttempts")}
                  </dt>
                  <dd className="font-medium tabular-nums">
                    {review.body.maxAttempts}
                  </dd>
                </div>
                {review.body.maxAttempts > 1 && (
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-muted-foreground">
                      {t("missions.fields.followUpAfterHours")}
                    </dt>
                    <dd className="font-medium tabular-nums">
                      {review.body.followUpAfterHours}
                    </dd>
                  </div>
                )}
                <div>
                  <dt className="text-muted-foreground">
                    {t("missions.fields.quietHours")}
                  </dt>
                  <dd>
                    {review.body.quietHours.start ===
                    review.body.quietHours.end ? (
                      t("missions.review.noQuiet")
                    ) : (
                      <bdi dir="ltr">
                        {[
                          review.body.quietHours.start,
                          review.body.quietHours.end,
                        ]
                          .map((hour) => `${String(hour).padStart(2, "0")}:00`)
                          .join(" – ")}
                      </bdi>
                    )}{" "}
                    · <bdi>{review.body.timezone}</bdi>
                  </dd>
                </div>
              </dl>
              <p className="text-muted-foreground text-sm">
                {t("missions.review.stop")}
              </p>
              {(stale || formError) && (
                <p role="alert" className="text-destructive text-sm">
                  {stale ? t("missions.review.outdated") : formError}
                </p>
              )}
            </>
          )}
          <DialogFooter>
            <Button
              className="min-h-11"
              variant="outline"
              disabled={create.isPending}
              onClick={() => {
                setReview(null);
                setFormError(null);
              }}
            >
              {t("missions.review.edit")}
            </Button>
            <Button
              className="min-h-11"
              disabled={stale || create.isPending}
              onClick={start}
            >
              {create.isPending && <Spinner />}
              {t("missions.start")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
