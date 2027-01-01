import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { Icons } from "@workspace/ui-web/icons";
import { Progress } from "@workspace/ui-web/progress";
import { Step, StepList } from "@workspace/ui-web/step-list";

import { pathsConfig } from "~/config/paths";
import { embedDomain } from "~/modules/agents/lib/widget-activity";
import { isolate } from "~/modules/common/records/format";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { formatCount } from "../lib/format";
import { nextStep, setupProgress, stepBlocker, stepHref } from "../lib/setup";
import { SetupHideButton } from "./setup-visibility";

import type { SetupData, SetupStep } from "../lib/setup";
import type { T } from "./overview-parts";
import type { MemberRole } from "@workspace/auth";

type Paths = ReturnType<typeof pathsConfig.dashboard.organization>;

/** The finished checklist, collapsed to one line. */
export function SetupDone({
  label,
  action,
}: {
  label: string;
  action: { href: string; label: string };
}) {
  return (
    <div
      data-testid="home-setup-done"
      className="bg-card flex flex-wrap items-center justify-between gap-x-4 rounded-xl border px-4 py-2 md:px-5"
    >
      <p className="flex min-h-9 items-center gap-2.5 text-sm">
        <Icons.CircleCheck
          aria-hidden
          className="text-success size-4 shrink-0"
        />
        {label}
      </p>
      <TurboLink
        href={action.href}
        className={cn(buttonVariants({ variant: "link" }), "px-0")}
      >
        {action.label}
      </TurboLink>
    </div>
  );
}

interface SetupCardProps {
  readonly t: T;
  readonly steps: SetupStep[];
  readonly setup: SetupData;
  readonly paths: Paths;
  readonly locale: string;
  /** Nothing waits beside it: the card has the whole width. */
  readonly isQuiet?: boolean;
  /** What this person may do. Left out, every step is offered. */
  readonly role?: MemberRole;
}

/** The way to a live agent: what is done, the one thing to do now, the rest. */
export function SetupCard({
  t,
  steps,
  setup,
  paths,
  locale,
  isQuiet = false,
  role = "owner",
}: SetupCardProps) {
  const progress = setupProgress(steps);
  const progressLabel = t("home.setup.progress", {
    done: formatCount(progress.done, locale),
    total: formatCount(progress.total, locale),
  });
  const next = nextStep(steps);
  const done = steps.filter((step) => step.done);
  // The workspace's own address ends its dashboard path.
  const setupPath = pathsConfig.setup.organization(
    paths.index.split("/").at(-1) ?? "",
  );

  const left = steps.filter((step) => !step.done);
  const row = (step: SetupStep) => {
    const blocker = stepBlocker(step.id, role);
    const isNext = step.id === next?.id;
    return (
      <SetupRow
        key={step.id}
        t={t}
        step={step}
        // The finished ones are folded, so the count goes on from there.
        number={formatCount(done.length + left.indexOf(step) + 1, locale)}
        body={
          !step.done && blocker && isNext
            ? t(
                blocker === "owner"
                  ? "home.setup.ownerPublishes"
                  : "home.setup.askAdmin",
              )
            : bodyOf(t, step, setup, locale)
        }
        href={
          blocker ? null : stepHref(step, setup.agent?.id, paths, setupPath)
        }
        isNext={isNext}
        isWide={isQuiet}
      />
    );
  };

  return (
    <section
      data-testid="home-setup"
      aria-labelledby="home-setup-title"
      className="bg-card text-card-foreground flex min-w-0 flex-col gap-3 rounded-xl border p-4 md:p-5"
    >
      <div className="flex items-start justify-between gap-2">
        <h2
          id="home-setup-title"
          className="min-w-0 pt-1.5 text-base leading-snug font-semibold max-md:pt-2.5"
        >
          {t("home.setup.title")}
        </h2>
        <SetupHideButton
          label={t("home.setup.hide")}
          description={t("home.setup.hideLabel")}
        />
      </div>
      <div className="flex items-center gap-3">
        <Progress
          value={progress.done}
          max={progress.total}
          aria-label={t("home.setup.title")}
          aria-valuetext={progressLabel}
          className="min-w-0 flex-1"
        />
        <p className="text-muted-foreground shrink-0 text-sm tabular-nums">
          {progressLabel}
        </p>
      </div>
      <div className="flex flex-col">
        {done.length > 0 && (
          <Disclosure
            label={t("home.setup.finished")}
            contentClassName="pt-0 pb-2"
          >
            <StepList>{done.map(row)}</StepList>
          </Disclosure>
        )}
        <StepList>{left.map(row)}</StepList>
      </div>
    </section>
  );
}

function SetupRow({
  t,
  step,
  number,
  body,
  href,
  isNext,
  isWide,
}: {
  t: T;
  step: SetupStep;
  number: string;
  body: string;
  href: string | null;
  isNext: boolean;
  isWide: boolean;
}) {
  const title = t(`home.setup.${step.id}.title`);
  // A later step says something only when something is going on.
  const hasBody =
    isNext ||
    step.done ||
    step.state === "processing" ||
    (step.optional && step.state === "waiting");
  return (
    <Step
      state={step.done ? "done" : isNext ? "current" : "later"}
      number={markOf(step, number)}
      title={
        <>
          {href && !isNext ? (
            <TurboLink
              href={href}
              className="focus-visible:outline-ring rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid pointer-coarse:-my-3 pointer-coarse:inline-block pointer-coarse:py-3"
            >
              {title}
            </TurboLink>
          ) : (
            title
          )}
          {step.optional && (
            <span className="text-muted-foreground font-normal">
              {" · "}
              {t("home.setup.optional")}
            </span>
          )}
        </>
      }
      stateLabel={step.done ? t("home.setup.done") : t("home.setup.notDone")}
      data-step={step.id}
      data-done={step.done}
      data-state={step.state}
    >
      {hasBody && (
        <div
          className={cn(
            "flex w-full flex-col items-start gap-3",
            isWide && "sm:flex-row sm:items-center sm:justify-between",
          )}
        >
          <p
            className="text-muted-foreground min-w-0"
            data-volatile={step.done || undefined}
          >
            {body}
          </p>
          {isNext && href && (
            <TurboLink href={href} className={cn(buttonVariants(), "shrink-0")}>
              {actionOf(t, step)}
            </TurboLink>
          )}
        </div>
      )}
    </Step>
  );
}

/** The body says in words what the turning wheel shows. */
function markOf(step: SetupStep, number: string): React.ReactNode {
  if (step.state === "processing") {
    return <Icons.Loader2 className="animate-spin" />;
  }
  return step.optional ? <Icons.Plus /> : number;
}

function actionOf(t: T, step: SetupStep): string {
  // The set-up opens where the person left it.
  if (step.id === "create") return t("home.setup.resume");
  return t(`home.setup.${step.id}.action`);
}

function bodyOf(
  t: T,
  step: SetupStep,
  setup: SetupData,
  locale: string,
): string {
  const name = isolate(setup.agent?.name ?? "");
  const since = (value: string | null) =>
    value ? formatRelativeTime(value, locale) : "";
  switch (step.id) {
    case "create":
      return step.done
        ? t("home.setup.create.done", { name })
        : t("home.setup.create.todo");
    case "knowledge":
      if (step.state === "needs-knowledge") {
        return t("home.setup.knowledge.needsKnowledge", { name });
      }
      if (step.state === "processing") {
        return t("home.setup.knowledge.processing", { name });
      }
      return step.done
        ? t("home.setup.knowledge.done", { name })
        : t("home.setup.knowledge.todo");
    case "preview":
      return step.done
        ? t("home.setup.preview.done")
        : t("home.setup.preview.todo");
    case "live":
      if (!step.done) return t("home.setup.live.todo");
      if (setup.widgetOrigin) {
        return t("home.setup.live.done", {
          host: isolate(embedDomain(setup.widgetOrigin)),
        });
      }
      return setup.widgetSeenAt
        ? t("home.setup.live.doneVisitor", { when: since(setup.widgetSeenAt) })
        : t("home.setup.live.doneLink");
    case "conversation":
      if (step.done) {
        return t("home.setup.conversation.done", {
          when: since(setup.firstConversationAt),
        });
      }
      return step.state === "waiting"
        ? t("home.setup.conversation.waiting")
        : t("home.setup.conversation.todo");
    case "whatsapp":
      if (step.state === "waiting") return t("home.setup.whatsapp.waiting");
      return step.done
        ? t("home.setup.whatsapp.done")
        : t("home.setup.whatsapp.todo");
  }
}
