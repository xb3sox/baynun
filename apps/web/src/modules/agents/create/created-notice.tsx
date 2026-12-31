"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";

import { StepActions } from "./step-actions";
import { StepHeading } from "./step-heading";

interface CreatedNoticeProps {
  readonly headingRef: React.Ref<HTMLHeadingElement>;
  readonly name: string | undefined;
  readonly onContinue: () => void;
  readonly onRestart: () => void;
}

/** The first step's address with an agent in it: nothing to fill in twice. */
export function CreatedNotice({
  headingRef,
  name,
  onContinue,
  onRestart,
}: CreatedNoticeProps) {
  const { t } = useTranslation("dashboard");
  return (
    <section
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-6"
    >
      <StepHeading
        ref={headingRef}
        title={t("agents.create.start.createdTitle")}
        description={t("agents.create.start.createdBody", {
          name: name ?? t("agents.defaultName"),
        })}
      />
      <StepActions>
        <Button onClick={onContinue}>
          {t("agents.create.start.continue")}
        </Button>
        <Button variant="ghost" onClick={onRestart}>
          {t("agents.create.start.another")}
        </Button>
      </StepActions>
    </section>
  );
}
