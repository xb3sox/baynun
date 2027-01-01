"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { RecordsApiError } from "~/modules/common/records/errors";
import { contacts } from "~/modules/contacts/lib/api";
import { inbox } from "~/modules/inbox/lib/api";
import { renderTemplatePreview } from "~/modules/inbox/lib/state";

import { missions } from "../../lib/api";
import {
  buildMissionBody,
  EMPTY_MISSION_DRAFT,
  errorsOfStep,
  failedStep,
  firstErrorField,
  isValidTimeZone,
  MISSION_STEPS,
  missionErrorKey,
  stepAfter,
  validateMissionDraft,
} from "../../lib/missions";
import { templateLine, templateTitle } from "../../lib/template-text";
import {
  FRESH_ON_RETURN,
  stateOf,
  useMissionSenders,
} from "./use-mission-senders";

import type { Mission } from "../../lib/api";
import type {
  MissionDraft,
  MissionErrors,
  MissionStep,
} from "../../lib/missions";
import type { Choices } from "./use-mission-senders";

type ErrorField = keyof MissionErrors;

function newDraft(): MissionDraft {
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    ...EMPTY_MISSION_DRAFT,
    timezone: isValidTimeZone(browserZone)
      ? browserZone
      : EMPTY_MISSION_DRAFT.timezone,
  };
}

const onlyOne = (choices: Choices) =>
  choices.items.length === 1 ? (choices.items[0]?.value ?? "") : "";

/**
 * The answers so far, with everything they point at: a choice that has only
 * one option is made, and a segment named in the address is taken when it is
 * one of the workspace's own.
 */
function useAnswers(organizationId: string, namedSegmentId: string | null) {
  const [initial] = useState(newDraft);
  const [typed, setTyped] = useState(initial);
  const isWhatsApp = typed.channel === "whatsapp";

  const senders = useMissionSenders(organizationId, typed.channel);
  const connectionId = isWhatsApp ? typed.connectionId || onlyOne(senders) : "";
  const channelId = isWhatsApp ? "" : typed.channelId || onlyOne(senders);
  const sender = senders.items.find(
    ({ value }) => value === (connectionId || channelId),
  );

  const templatesQuery = useQuery({
    ...inbox.queries.templates(organizationId, connectionId),
    ...FRESH_ON_RETURN,
    enabled: connectionId !== "",
  });
  const approved = (templatesQuery.data?.templates ?? []).filter(
    ({ status }) => status === "approved",
  );
  const template = approved.find(({ id }) => id === typed.templateId);

  const segmentsQuery = useQuery({
    ...contacts.queries.segments(organizationId),
    ...FRESH_ON_RETURN,
  });
  const segments = segmentsQuery.data ?? [];
  const segmentId =
    typed.segmentId ||
    (segments.find(({ id }) => id === namedSegmentId)?.id ?? "");
  const segment = segments.find(({ id }) => id === segmentId);

  const draft: MissionDraft = { ...typed, connectionId, channelId, segmentId };
  return {
    draft,
    typed,
    setTyped,
    isDirty: Object.keys(initial).some(
      (key) =>
        typed[key as keyof MissionDraft] !== initial[key as keyof MissionDraft],
    ),
    variableCount: template?.variableCount ?? 0,
    sender,
    senders,
    template,
    templates: {
      ...stateOf(templatesQuery),
      items: approved.map(({ id, name, languageCode, bodyText }) => ({
        value: id,
        // The language only tells apart two of the same name.
        label:
          approved.filter((other) => other.name === name).length > 1
            ? `${templateTitle(name)} (${languageCode})`
            : templateTitle(name),
        text: templateLine(bodyText),
      })),
    } satisfies Choices,
    segment,
    segments: {
      ...stateOf(segmentsQuery),
      items: segments.map(({ id, name }) => ({ value: id, label: name })),
    } satisfies Choices,
    /** The first message as the customer gets it. */
    opening: template
      ? renderTemplatePreview(template.bodyText, draft.parameters)
      : isWhatsApp
        ? ""
        : draft.message.trim(),
  };
}

type Answers = ReturnType<typeof useAnswers>;

/**
 * What the last step shows of things that others can change meanwhile; null
 * when one of them is gone.
 */
function reviewedFacts({
  draft,
  sender,
  segment,
  template,
  opening,
}: Answers): string | null {
  if (!sender || !segment) return null;
  if (draft.channel === "whatsapp" && !template) return null;
  return JSON.stringify([
    segment.id,
    segment.updatedAt,
    sender.value,
    sender.label,
    template?.id,
    template?.name,
    opening,
  ]);
}

/** A new mission: its answers, the step that is open, and the start. */
export function useMissionSetup({
  organizationId,
  namedSegmentId,
  onInvalid,
  onStarted,
}: {
  organizationId: string;
  namedSegmentId: string | null;
  /** Continue found an answer missing: put the person at it. */
  onInvalid: (field: ErrorField) => void;
  onStarted: (mission: Mission) => void;
}) {
  const queryClient = useQueryClient();
  const answers = useAnswers(organizationId, namedSegmentId);
  const { draft, typed, setTyped, variableCount } = answers;

  const [step, setStep] = useState<MissionStep>("goal");
  const [furthest, setFurthest] = useState<MissionStep>("goal");
  const [errors, setErrors] = useState<MissionErrors>({});
  const [failure, setFailure] = useState<{
    step: MissionStep;
    error: unknown;
  }>();
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [wasChannelChanged, setWasChannelChanged] = useState(false);
  const [isStarted, setIsStarted] = useState(false);
  /** Two quick clicks start one mission: state would be a render late. */
  const isSending = useRef(false);

  const facts = reviewedFacts(answers);
  const isOutdated =
    step === "review" && !isStarted && (facts === null || facts !== reviewed);

  const create = useMutation({
    ...missions.mutations.create,
    // Said on the step it belongs to, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: missions.queries.all(organizationId),
      }),
  });

  const open = (next: MissionStep) => {
    setStep(next);
    setErrors({});
    if (MISSION_STEPS.indexOf(next) > MISSION_STEPS.indexOf(furthest)) {
      setFurthest(next);
    }
    if (next === "review") setReviewed(facts);
  };

  return {
    ...answers,
    step,
    furthest,
    errors,
    /** Why the start was refused, on the step that can put it right. */
    failure: failure?.step === step ? failure.error : undefined,
    isOutdated,
    wasChannelChanged,
    isStarting: create.isPending || isStarted,
    isDirty: answers.isDirty && !isStarted,
    /** Every answer of the step still stands. */
    isComplete: (id: MissionStep) =>
      !firstErrorField(validateMissionDraft(draft, variableCount), id),
    /** Changes answers; the error of `field` goes with the old one. */
    change: (patch: Partial<MissionDraft>, field?: ErrorField) => {
      setTyped((current) => ({ ...current, ...patch }));
      if (field) setErrors((current) => ({ ...current, [field]: undefined }));
      setFailure(undefined);
    },
    /** Another channel has other senders: what was chosen there falls away. */
    changeChannel: (channel: MissionDraft["channel"]) => {
      if (channel === draft.channel) return;
      setWasChannelChanged(
        Boolean(typed.connectionId || typed.channelId || typed.templateId),
      );
      setTyped({
        ...typed,
        channel,
        connectionId: "",
        templateId: "",
        parameters: [],
        channelId: "",
      });
      setErrors({});
      setFailure(undefined);
    },
    open: (next: MissionStep) => {
      setFailure(undefined);
      open(next);
    },
    goOn: () => {
      const all = validateMissionDraft(draft, variableCount);
      const missing = firstErrorField(all, step);
      if (missing) {
        setErrors(errorsOfStep(all, step));
        onInvalid(missing);
        return;
      }
      setWasChannelChanged(false);
      setFailure(undefined);
      open(stepAfter(step, furthest, all));
    },
    start: () => {
      if (step !== "review" || isOutdated || isSending.current) return;
      isSending.current = true;
      create.mutate(
        { organizationId, body: buildMissionBody(draft, variableCount) },
        {
          onSuccess: ({ mission }) => {
            // Nothing is left to lose: the page may go.
            setIsStarted(true);
            onStarted(mission);
          },
          onError: (error) => {
            isSending.current = false;
            const next = failedStep(
              error instanceof RecordsApiError
                ? missionErrorKey(
                    { status: error.status, code: error.code },
                    "create",
                  )
                : null,
            );
            open(next);
            setFailure({ step: next, error });
            // What it pointed at may be gone: the last step then says so.
            for (const { refetch } of [
              answers.senders,
              answers.templates,
              answers.segments,
            ]) {
              refetch();
            }
          },
        },
      );
    },
  };
}

export type MissionSetupState = ReturnType<typeof useMissionSetup>;
