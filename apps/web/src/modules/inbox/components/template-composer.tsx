"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { inbox } from "../lib/api";
import { renderTemplatePreview } from "../lib/state";
import { CollisionNotice } from "./collision-notice";

/**
 * Shown instead of the free-form reply when the WhatsApp 24h window has
 * closed: pick an approved template, fill its variables, preview, send.
 */
export function TemplateComposer({
  organizationId,
  connectionId,
  optedOut,
  isSending,
  onSend,
  onDraftChange,
  collision = false,
  onReviewCollision,
}: {
  organizationId: string;
  connectionId: string;
  optedOut: boolean;
  isSending: boolean;
  /** Resolves once stored; the form is then cleared. */
  onSend: (input: {
    templateId: string;
    parameters: string[];
    acceptCollision?: boolean;
  }) => Promise<unknown>;
  /** The template is filled in and can be sent, or no longer. */
  onDraftChange?: (hasDraft: boolean) => void;
  /** Someone else replied since the thread opened: the template waits. */
  collision?: boolean;
  onReviewCollision?: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(inbox.queries.templates(organizationId, connectionId));
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [values, setValues] = useState<string[]>([]);
  const selectId = useId();
  const previewId = useId();

  const approved = (query.data?.templates ?? []).filter(
    (tpl) => tpl.status === "approved",
  );
  const template = approved.find((tpl) => tpl.id === templateId) ?? null;
  const filled = template
    ? Array.from({ length: template.variableCount }, (_, i) =>
        (values[i] ?? "").trim(),
      )
    : [];
  const isReady = !!template && !optedOut && filled.every((v) => v.length > 0);
  const canSend = isReady && !isSending;
  useEffect(() => {
    onDraftChange?.(isReady);
    return () => onDraftChange?.(false);
  }, [isReady, onDraftChange]);

  const submit = async ({ acceptCollision = false } = {}) => {
    if (!template || !canSend) return;
    try {
      await onSend({
        templateId: template.id,
        parameters: filled,
        ...(acceptCollision ? { acceptCollision } : {}),
      });
      setTemplateId(null);
      setValues([]);
    } catch {
      // Values stay; the error toast explains.
    }
  };

  return (
    // Capped so the thread stays readable on a phone.
    <div className="flex max-h-[45dvh] flex-col gap-3 pt-1">
      <p
        role="status"
        className="flex shrink-0 items-start gap-2 px-2.5 text-sm text-pretty"
      >
        <Icons.ClockFading
          aria-hidden
          className="text-warning mt-0.5 size-4 shrink-0"
        />
        {t("inbox.template.windowClosed")}
      </p>
      {optedOut ? null : query.isPending ? (
        <Skeleton className="mx-2.5 mb-1.5 h-9 max-md:h-11" />
      ) : query.isError ? (
        <div className="flex items-center justify-between gap-2 px-2.5 pb-1.5 text-sm">
          <div className="flex flex-col gap-0.5">
            <span>{t("inbox.template.loadError")}</span>
            <span className="text-muted-foreground">{t("loadError.fix")}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void query.refetch()}
          >
            {t("inbox.retry")}
          </Button>
        </div>
      ) : approved.length === 0 ? (
        <p className="text-muted-foreground px-2.5 pb-1.5 text-sm">
          {t("inbox.template.empty")}
        </p>
      ) : (
        <form
          className="flex min-h-0 flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {/* The fields scroll; Send stays in view. */}
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-2.5 pb-1.5">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={selectId}>{t("inbox.template.pick")}</Label>
              <Select
                items={approved.map((tpl) => ({
                  value: tpl.id,
                  label: `${tpl.name} (${tpl.languageCode})`,
                }))}
                value={templateId}
                onValueChange={(next) => {
                  setTemplateId(next);
                  setValues([]);
                }}
              >
                <SelectTrigger id={selectId} className="w-full">
                  <SelectValue
                    placeholder={t("inbox.template.pickPlaceholder")}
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
            </div>
            {template
              ? Array.from({ length: template.variableCount }, (_, i) => (
                  <VariableInput
                    key={`${template.id}-${i}`}
                    index={i + 1}
                    value={values[i] ?? ""}
                    describedBy={previewId}
                    onChange={(next) =>
                      setValues((prev) => {
                        const copy = [...prev];
                        copy[i] = next;
                        return copy;
                      })
                    }
                  />
                ))
              : null}
            {template ? (
              <div className="flex flex-col gap-1">
                <span className="text-muted-foreground text-xs">
                  {t("inbox.template.preview")}
                </span>
                <p
                  id={previewId}
                  dir="auto"
                  aria-live="polite"
                  className="bg-muted rounded-lg px-3 py-2 text-sm whitespace-pre-wrap"
                >
                  {renderTemplatePreview(template.bodyText, values)}
                </p>
              </div>
            ) : null}
          </div>
          {collision ? (
            <CollisionNotice
              busy={isSending}
              onSendAnyway={() => void submit({ acceptCollision: true })}
              onReview={() => onReviewCollision?.()}
            />
          ) : null}
          <div className="flex shrink-0 justify-end">
            <Button
              type="submit"
              size="sm"
              variant={canSend && !collision ? "default" : "outline"}
              disabled={!canSend}
            >
              <Icons.SendHorizontal aria-hidden className="rtl:-scale-x-100" />
              {t("inbox.template.send")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function VariableInput({
  index,
  value,
  describedBy,
  onChange,
}: {
  index: number;
  value: string;
  describedBy: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        {t("inbox.template.variable", { n: index })}{" "}
        <span dir="ltr" className="text-muted-foreground">
          {`{{${index}}}`}
        </span>
      </Label>
      <Input
        id={id}
        dir="auto"
        value={value}
        maxLength={1024}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value.replace(/[\n\r\t]/g, " "))}
      />
    </div>
  );
}
