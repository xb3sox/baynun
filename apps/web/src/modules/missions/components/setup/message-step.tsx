"use client";

import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { ChoiceChips } from "@workspace/ui-web/choice-chips";
import { Input } from "@workspace/ui-web/input";
import { Textarea } from "@workspace/ui-web/textarea";

import { isolate } from "~/modules/common/records/format";

import { MAX_OPENING_CHARS, MISSION_CHANNELS } from "../../lib/missions";
import { placeOf } from "../../lib/template-text";
import { MessagePreview } from "./message-preview";
import { SENDER_TEXT } from "./sender-text";
import { SetupChoice, SetupError, SetupField } from "./setup-field";

import type { StepProps } from "./step-props";

export function MessageStep(props: StepProps) {
  const { t } = useTranslation("dashboard");
  const { setup, errorOf, paths } = props;
  const { draft, senders, change } = setup;
  const channelLabel = useId();
  const isWhatsApp = draft.channel === "whatsapp";
  const sender = SENDER_TEXT[draft.channel];
  const senderField = isWhatsApp ? "connectionId" : "channelId";

  return (
    <>
      <div className="flex flex-col gap-2">
        <p id={channelLabel} className="text-sm font-medium">
          {t("missions.fields.channel")}
        </p>
        <ChoiceChips
          labelledBy={channelLabel}
          options={MISSION_CHANNELS.map((channel) => ({
            value: channel,
            label: t(`missions.fields.channelOptions.${channel}`),
          }))}
          value={draft.channel}
          onChange={setup.changeChannel}
        />
        <p
          role="status"
          className="text-muted-foreground text-[0.8125rem] empty:hidden"
        >
          {setup.wasChannelChanged ? t("missions.steps.channelChanged") : null}
        </p>
      </div>
      <SetupChoice
        // Another channel asks for another thing: no menu stays open over it.
        key={draft.channel}
        field={senderField}
        label={t(sender.label)}
        placeholder={t(sender.placeholder)}
        choices={senders}
        empty={{
          text: t(sender.empty),
          href: paths.channels,
          linkLabel: t("missions.links.channels"),
        }}
        value={draft[senderField]}
        onChange={(value) =>
          isWhatsApp
            ? change(
                { connectionId: value, templateId: "", parameters: [] },
                "connectionId",
              )
            : change({ channelId: value }, "channelId")
        }
        error={errorOf(senderField)}
        isLtr={isWhatsApp}
      />
      {isWhatsApp ? (
        <TemplateFields {...props} />
      ) : (
        <SetupField
          field="message"
          label={t("missions.fields.message")}
          hint={t("missions.fields.messageHint")}
          error={errorOf("message")}
        >
          {(control) => (
            <Textarea
              {...control}
              dir="auto"
              rows={4}
              maxLength={MAX_OPENING_CHARS}
              className="md:text-sm"
              value={draft.message}
              onChange={(event) =>
                change({ message: event.target.value }, "message")
              }
            />
          )}
        </SetupField>
      )}
    </>
  );
}

/** A field is named by the words beside its place in the message. */
const PLACE_LABEL = {
  after: "missions.fields.valueAfter",
  before: "missions.fields.valueBefore",
} as const;

function TemplateFields({ setup, errorOf, paths }: StepProps) {
  const { t } = useTranslation("dashboard");
  const { draft, template, templates, variableCount, change } = setup;
  // A number comes first: there is nothing to choose from before it.
  if (!draft.connectionId) return null;
  const error = errorOf("parameters");
  return (
    <>
      <SetupChoice
        field="templateId"
        label={t("missions.fields.template")}
        placeholder={t("missions.fields.templatePlaceholder")}
        choices={templates}
        empty={{
          text: t("missions.fields.noTemplates"),
          href: paths.channels,
          linkLabel: t("missions.links.channels"),
        }}
        value={draft.templateId}
        onChange={(templateId) =>
          change({ templateId, parameters: [] }, "templateId")
        }
        error={errorOf("templateId")}
        isLtr
      />
      {template ? (
        <MessagePreview body={template.bodyText} values={draft.parameters} />
      ) : null}
      {template
        ? Array.from({ length: variableCount }, (_, index) => {
            const value = draft.parameters[index] ?? "";
            const isMissing = Boolean(error) && !value.trim();
            const place = placeOf(template.bodyText, index + 1);
            return (
              <SetupField
                key={`${template.id}-${index}`}
                field={`parameter-${index}`}
                label={
                  place
                    ? t(PLACE_LABEL[place.side], {
                        words: isolate(place.words),
                      })
                    : t("inbox.template.variable", { n: index + 1 })
                }
              >
                {(control) => (
                  <Input
                    {...control}
                    dir="auto"
                    maxLength={1024}
                    aria-invalid={isMissing || undefined}
                    aria-describedby={
                      [
                        control["aria-describedby"],
                        isMissing ? "mission-parameters-error" : undefined,
                      ]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    value={value}
                    onChange={(event) => {
                      const parameters = [...draft.parameters];
                      parameters[index] = event.target.value.replace(
                        /[\n\r\t]/g,
                        " ",
                      );
                      change({ parameters }, "parameters");
                    }}
                  />
                )}
              </SetupField>
            );
          })
        : null}
      {error ? (
        <SetupError id="mission-parameters-error">{error}</SetupError>
      ) : null}
    </>
  );
}
