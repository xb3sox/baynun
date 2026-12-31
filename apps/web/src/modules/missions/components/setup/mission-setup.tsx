"use client";

import { useEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";
import { Step, StepList } from "@workspace/ui-web/step-list";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { MISSION_STEPS } from "../../lib/missions";
import { useMissionErrorText } from "../../lib/use-mission-error";
import { BackToMissions } from "../back-to-missions";
import { FollowUpsStep } from "./follow-ups-step";
import { GoalStep } from "./goal-step";
import { MessageStep } from "./message-step";
import { MissionSetupSkeleton } from "./mission-setup-skeleton";
import { fieldId, SetupError } from "./setup-field";
import { SETUP_CARD, SETUP_ROW } from "./setup-layout";
import { FullAnswer, StepAnswer } from "./step-answer";
import { useMissionSetup } from "./use-mission-setup";
import { WhoStep } from "./who-step";

import type { MissionErrors, MissionStep } from "../../lib/missions";
import type { StepProps } from "./step-props";

export function MissionSetupView({ segmentId }: { segmentId: string | null }) {
  const { activeOrganization } = useActiveOrganization();
  if (!activeOrganization) return <MissionSetupSkeleton />;
  return (
    <MissionSetup
      key={activeOrganization.id}
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
      segmentId={segmentId}
    />
  );
}

/** Where the person types the answer that is missing. */
function focusAnswer(field: keyof MissionErrors, parameters: string[]) {
  const missing = parameters.findIndex((value) => !value.trim());
  const target =
    field === "parameters"
      ? `parameter-${missing < 0 ? parameters.length : missing}`
      : field === "quietHours"
        ? "quietStart"
        : field;
  // An error can open the part its field is in: wait for it to be there.
  requestAnimationFrame(() =>
    document.getElementById(fieldId(target))?.focus(),
  );
}

/**
 * A new mission, one question at a time. What was answered stays in view and
 * opens again with Edit; nothing is saved or sent before Start.
 */
export function MissionSetup({
  organizationId,
  organizationSlug,
  segmentId,
}: {
  organizationId: string;
  organizationSlug: string;
  /** A segment named in the address, from its menu in Contacts. */
  segmentId: string | null;
}) {
  const { t } = useTranslation("dashboard");
  const router = useLocaleRouter();
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const heading = useRef<HTMLHeadingElement>(null);
  const answers = useRef<HTMLOListElement>(null);
  const setup = useMissionSetup({
    organizationId,
    namedSegmentId: segmentId,
    onInvalid: (field) => focusAnswer(field, setup.draft.parameters),
    onStarted: (mission) => {
      toast.add({ title: t("missions.started"), type: "success" });
      router.push(paths.mission(mission.id));
    },
  });
  const { step, errors } = setup;

  // The next question replaces the one that had the focus. The last look
  // starts at the first answer, not at the button below them.
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    if (step !== "review") {
      // A phone keeps "Step 3 of 5", right above the question, in view too.
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "nearest" });
      return;
    }
    answers.current?.focus({ preventScroll: true });
    answers.current?.scrollIntoView({ block: "start" });
  }, [step]);

  const errorOf = (field: keyof MissionErrors) => {
    const error = errors[field];
    if (!error) return undefined;
    return t(errorText(field, error));
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <LeaveGuard isDirty={setup.isDirty} />
      <div className="flex flex-col gap-2">
        <BackToMissions href={paths.missions} />
        <PageHeader title={t("missions.new")} />
      </div>
      <form
        noValidate
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (step !== "review") setup.goOn();
        }}
      >
        <PhoneProgress step={step} />
        <StepList
          ref={answers}
          tabIndex={-1}
          aria-label={t(
            step === "review"
              ? "missions.steps.review.title"
              : "missions.steps.label",
          )}
          className={cn("scroll-mt-48 outline-none", SETUP_CARD)}
        >
          {MISSION_STEPS.map((id) => (
            <SetupRow
              key={id}
              id={id}
              heading={heading}
              setup={setup}
              errorOf={errorOf}
              organizationId={organizationId}
              paths={paths}
            />
          ))}
        </StepList>
      </form>
    </div>
  );
}

function errorText(field: keyof MissionErrors, error: string) {
  switch (field) {
    case "goal":
      return error === "tooShort"
        ? ("missions.formErrors.goalTooShort" as const)
        : ("missions.formErrors.goal" as const);
    case "maxAttempts":
    case "followUpAfterHours":
    case "quietHours":
    case "timezone":
      return `missions.formErrors.${field}Range` as const;
    default:
      return `missions.formErrors.${field}` as const;
  }
}

/** "Step 3 of 5": a phone shows one step, so it says which. */
function PhoneProgress({ step }: { step: MissionStep }) {
  const { t } = useTranslation("dashboard");
  const current = MISSION_STEPS.indexOf(step);
  return (
    <div className="flex items-center gap-3 md:hidden">
      <p className="text-muted-foreground shrink-0 text-sm">
        {t("missions.steps.progress", {
          step: current + 1,
          total: MISSION_STEPS.length,
        })}
      </p>
      <span aria-hidden className="flex flex-1 justify-end gap-1">
        {MISSION_STEPS.map((id, index) => (
          <span
            key={id}
            className={cn(
              "h-1 w-full max-w-10 rounded-full",
              index <= current ? "bg-primary" : "bg-border",
            )}
          />
        ))}
      </span>
    </div>
  );
}

const STEP_FORMS = {
  goal: GoalStep,
  who: WhoStep,
  message: MessageStep,
  followUps: FollowUpsStep,
  review: LastLook,
} as const satisfies Record<MissionStep, React.ComponentType<StepProps>>;

interface SetupRowProps extends StepProps {
  id: MissionStep;
  heading: React.Ref<HTMLHeadingElement>;
}

function SetupRow({ id, heading, ...props }: SetupRowProps) {
  const { t } = useTranslation("dashboard");
  const { setup, organizationId } = props;
  const isOpen = setup.step === id;
  const isReview = setup.step === "review";
  const isVisited =
    MISSION_STEPS.indexOf(id) < MISSION_STEPS.indexOf(setup.furthest);
  const isDone = isVisited && setup.isComplete(id);
  const label = t(`missions.steps.${id}.label`);
  const StepForm = STEP_FORMS[id];

  return (
    <Step
      state={isOpen ? "current" : isDone ? "done" : "later"}
      number={MISSION_STEPS.indexOf(id) + 1}
      stateLabel={!isOpen && isDone ? t("missions.steps.done") : undefined}
      className={cn(
        SETUP_ROW,
        !isOpen && !isReview && "max-md:hidden",
        // The one step a phone shows has its number above it.
        isOpen && "max-md:border-0 max-md:[&>[aria-hidden]]:hidden",
      )}
      title={
        isOpen ? (
          <h2
            ref={heading}
            tabIndex={-1}
            className="scroll-mt-24 text-base text-balance outline-none max-md:scroll-mt-36 max-md:text-xl"
          >
            {t(`missions.steps.${id}.title`)}
          </h2>
        ) : (
          <h2 className={cn(isReview && "text-foreground font-semibold")}>
            {label}
          </h2>
        )
      }
    >
      {isOpen ? (
        <div className="flex w-full flex-col gap-5 pt-2">
          <StepForm {...props} />
          <StepFailure setup={setup} />
          <StepActions setup={setup} />
        </div>
      ) : isVisited ? (
        <>
          {isReview ? (
            <div className="flex w-full flex-col gap-1">
              <FullAnswer
                setup={setup}
                step={id}
                organizationId={organizationId}
              />
            </div>
          ) : (
            <p dir="auto" className="w-full truncate">
              <StepAnswer setup={setup} step={id} />
            </p>
          )}
          {/* At the end of the row's first line, whatever is below it. */}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-muted-foreground absolute end-2 top-3 max-md:-end-3 max-md:top-1.5"
            aria-label={`${t("missions.steps.edit")}: ${label}`}
            disabled={setup.isStarting}
            onClick={() => setup.open(id)}
          >
            {t("missions.steps.edit")}
          </Button>
        </>
      ) : null}
    </Step>
  );
}

/** What happens at the start, and what a stop does. The answers stand above. */
function LastLook({ setup }: StepProps) {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <div className="flex flex-col gap-2 text-pretty">
        <p>{t("missions.review.exclusions")}</p>
        <p className="text-muted-foreground">{t("missions.review.stop")}</p>
      </div>
      {setup.isOutdated ? (
        <SetupError>{t("missions.review.outdated")}</SetupError>
      ) : null}
    </>
  );
}

function StepFailure({ setup }: Pick<StepProps, "setup">) {
  const failureText = useMissionErrorText("create");
  if (!setup.failure || setup.isOutdated) return null;
  return <SetupError>{failureText(setup.failure)}</SetupError>;
}

function StepActions({ setup }: Pick<StepProps, "setup">) {
  const { t } = useTranslation("dashboard");
  const before = MISSION_STEPS[MISSION_STEPS.indexOf(setup.step) - 1];
  return (
    <div className="max-md:bg-background flex gap-2 max-md:sticky max-md:bottom-0 max-md:z-10 max-md:border-t max-md:pt-2.5 max-md:pb-[max(0.625rem,env(safe-area-inset-bottom))] max-sm:-mx-4 max-sm:px-4 max-md:[&>*]:flex-1">
      {before ? (
        <Button
          type="button"
          variant="outline"
          className="md:hidden"
          disabled={setup.isStarting}
          onClick={() => setup.open(before)}
        >
          {t("missions.steps.back")}
        </Button>
      ) : null}
      {setup.step === "review" ? (
        // Never the form's own button: Enter does not start a mission.
        <Button
          type="button"
          disabled={setup.isStarting || setup.isOutdated}
          onClick={setup.start}
        >
          {setup.isStarting ? <Spinner /> : null}
          {t("missions.start")}
        </Button>
      ) : (
        <Button type="submit">{t("missions.steps.continue")}</Button>
      )}
    </div>
  );
}
