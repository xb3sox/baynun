"use client";

import { useTranslation } from "@workspace/i18n";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";

import { approvalHint } from "./approval-hint";
import { QuietLine } from "./follow-ups-step";
import { SentMessage } from "./message-preview";
import { SENDER_TEXT } from "./sender-text";
import { useAudience } from "./use-audience";

import type { MissionStep } from "../../lib/missions";
import type { MissionSetupState } from "./use-mission-setup";

interface StepAnswerProps {
  setup: MissionSetupState;
  step: MissionStep;
}

/** What a step was answered with, in one line. */
export function StepAnswer({ setup, step }: StepAnswerProps) {
  const { t } = useTranslation("dashboard");
  const { draft, segment, opening } = setup;
  if (step === "goal") return draft.goal.trim();
  if (step === "who") return segment?.name;
  if (step === "message") {
    return (
      <>
        {t(`missions.fields.channelOptions.${draft.channel}`)}
        {" · "}
        <bdi>{opening}</bdi>
      </>
    );
  }
  if (step === "followUps") {
    return (
      <>
        {t("missions.messages", { count: Number(draft.maxAttempts) })}
        {" · "}
        {t(`missions.approval.${draft.approval}`)}
      </>
    );
  }
  return null;
}

/** All of it, for the last look before the start. */
export function FullAnswer({
  setup,
  step,
  organizationId,
}: StepAnswerProps & { organizationId: string }) {
  if (step === "goal") return <GoalAnswer setup={setup} />;
  if (step === "who") {
    return <WhoAnswer setup={setup} organizationId={organizationId} />;
  }
  if (step === "message") return <MessageAnswer setup={setup} />;
  if (step === "followUps") return <FollowUpsAnswer setup={setup} />;
  return null;
}

type AnswerProps = Pick<StepAnswerProps, "setup">;

function GoalAnswer({ setup: { draft } }: AnswerProps) {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <p dir="auto" className="wrap-anywhere">
        {draft.goal.trim()}
      </p>
      <DetailList>
        <AnswerRow label={t("missions.fields.name")}>
          <bdi>{draft.name.trim()}</bdi>
        </AnswerRow>
      </DetailList>
    </>
  );
}

function WhoAnswer({
  setup: { draft, segment },
  organizationId,
}: AnswerProps & { organizationId: string }) {
  const audience = useAudience(organizationId, draft.segmentId);
  return (
    <>
      <p dir="auto" className="wrap-anywhere">
        {segment?.name}
      </p>
      <p className="text-muted-foreground min-h-lh">{audience}</p>
    </>
  );
}

function MessageAnswer({ setup: { draft, sender, opening } }: AnswerProps) {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <DetailList>
        <AnswerRow label={t("missions.fields.channel")}>
          {t(`missions.fields.channelOptions.${draft.channel}`)}
        </AnswerRow>
        <AnswerRow label={t(SENDER_TEXT[draft.channel].label)}>
          <bdi dir={draft.channel === "whatsapp" ? "ltr" : undefined}>
            {sender?.label}
          </bdi>
        </AnswerRow>
      </DetailList>
      {opening ? <SentMessage text={opening} /> : null}
    </>
  );
}

function FollowUpsAnswer({ setup: { draft } }: AnswerProps) {
  const { t } = useTranslation("dashboard");
  return (
    <DetailList>
      <AnswerRow label={t("missions.fields.maxAttempts")}>
        {draft.maxAttempts}
      </AnswerRow>
      <AnswerRow label={t("missions.fields.followUpAfterHours")}>
        {draft.followUpAfterHours}
      </AnswerRow>
      <AnswerRow label={t("missions.fields.approval")}>
        {t(`missions.approval.${draft.approval}`)}
        <span className="text-muted-foreground block">
          {t(approvalHint(draft.approval, draft.channel))}
        </span>
      </AnswerRow>
      <AnswerRow label={t("missions.fields.quietHours")}>
        <QuietLine draft={draft} />
      </AnswerRow>
    </DetailList>
  );
}

/** The longest label on one line, where there is room for it. */
function AnswerRow(props: React.ComponentProps<typeof DetailRow>) {
  return (
    <DetailRow
      className="min-h-8 py-1 @md:grid-cols-[11rem_minmax(0,1fr)]"
      {...props}
    />
  );
}
