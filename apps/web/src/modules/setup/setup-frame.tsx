"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { Logo } from "~/modules/common/wordmark";

import { FlowStepNav } from "../agents/components/flow-step-nav";
import { SetupMenu } from "./setup-menu";

import type { FlowStep } from "../agents/lib/create-flow";
import type { SetupUser } from "./setup-menu";

export interface SetupSteps {
  readonly current: FlowStep;
  readonly hasAgent?: boolean;
  /** The step must not be left yet. */
  readonly isBusy?: boolean;
  readonly onGoTo?: (step: FlowStep) => void;
}

interface SetupFrameProps {
  readonly user: SetupUser;
  /** Left out where there is nothing to set up: no access, no account. */
  readonly steps?: SetupSteps;
  /** The workspace's Home, once there is a workspace. */
  readonly laterHref?: string;
  readonly className?: string;
  readonly children: React.ReactNode;
}

/** The first run's own page: the steps on top, no side menu, one task. */
export function SetupFrame({
  user,
  steps,
  laterHref,
  className,
  children,
}: SetupFrameProps) {
  const { t } = useTranslation(["common", "dashboard"]);

  return (
    <>
      <header className="grid shrink-0 grid-cols-[1fr_auto] items-center gap-x-4 px-4 md:grid-cols-[1fr_auto_1fr] md:px-6">
        <div className="flex h-14 items-center md:h-16">
          <TurboLink
            href={pathsConfig.index}
            className="focus-visible:outline-ring flex min-h-11 items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <Logo name={t("common:wordmark")} className="h-7" />
          </TurboLink>
        </div>
        {steps && <Steps {...steps} />}
        <div className="flex items-center justify-end gap-1 max-md:col-start-2 max-md:row-start-1 md:col-start-3">
          {laterHref && !steps?.isBusy && (
            <TurboLink
              href={laterHref}
              className={cn(
                buttonVariants({ variant: "ghost" }),
                "text-muted-foreground",
              )}
            >
              {t("dashboard:setup.later")}
            </TurboLink>
          )}
          <SetupMenu user={user} />
        </div>
      </header>
      <main
        id="main"
        tabIndex={-1}
        className={cn(
          "flex w-full flex-1 flex-col px-4 outline-none md:px-6",
          className,
        )}
      >
        {children}
      </main>
    </>
  );
}

function Steps({
  current,
  hasAgent = false,
  isBusy = false,
  onGoTo,
}: SetupSteps) {
  const { t } = useTranslation("dashboard");
  // Adding facts by hand is still about the business, not a step of its own.
  const business = hasAgent ? "knowledge" : "start";
  const steps = [
    { id: business, label: t("agents.create.steps.start") },
    { id: "preview", label: t("agents.create.steps.preview") },
    { id: "live", label: t("agents.create.steps.live") },
  ] as const;

  return (
    <FlowStepNav
      label={t("agents.create.steps.label")}
      steps={steps}
      current={current === "start" ? business : current}
      hasAgent={hasAgent}
      busy={isBusy}
      goToLabel={(index) => t("agents.create.steps.goTo", { index })}
      numberLabel={(index) => t("agents.create.steps.number", { index })}
      progressLabel={(index, name) =>
        t("setup.progress", { index, total: steps.length, name })
      }
      onGoTo={(step) => onGoTo?.(step)}
      className="max-md:col-span-2 max-md:row-start-2 max-md:pb-3"
    />
  );
}
