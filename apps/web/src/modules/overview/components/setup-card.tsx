import { Button } from "@workspace/ui-web/button";
import { Card, CardContent, CardHeader } from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Progress } from "@workspace/ui-web/progress";

import { embedDomain } from "~/modules/agents/lib/widget-activity";
import { isolate } from "~/modules/common/records/format";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { formatCount } from "../lib/format";
import { setupProgress } from "../lib/setup";
import { SetupHideButton } from "./setup-visibility";

import type { SetupStep } from "../lib/setup";
import type { Overview, T } from "./overview-parts";
import type { pathsConfig } from "~/config/paths";

type Paths = ReturnType<typeof pathsConfig.dashboard.organization>;

interface SetupAction {
  href: string;
  label: string;
}

/** The finished checklist, collapsed to one line. */
export function SetupDone({
  label,
  action,
}: {
  label: string;
  action: SetupAction;
}) {
  return (
    <div
      data-testid="home-setup-done"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2"
    >
      <p className="flex items-center gap-2 text-sm">
        <span
          aria-hidden
          className="bg-success text-success-foreground grid size-5 place-items-center rounded-full"
        >
          <Icons.Check className="size-3" />
        </span>
        {label}
      </p>
      <Button
        size="sm"
        variant="ghost"
        nativeButton={false}
        render={<TurboLink href={action.href} />}
      >
        {action.label}
        <Icons.ArrowRight className="rtl:-scale-x-100" />
      </Button>
    </div>
  );
}

export function SetupCard({
  t,
  steps,
  setup,
  paths,
  locale,
}: {
  t: T;
  steps: SetupStep[];
  setup: Overview["setup"];
  paths: Paths;
  locale: string;
}) {
  const progress = setupProgress(steps);
  const progressLabel = t("home.setup.progress", {
    done: formatCount(progress.done, locale),
    total: formatCount(progress.total, locale),
  });
  const agent = setup.agent;
  const name = isolate(agent?.name ?? "");
  const since = (value: string | null) =>
    value ? formatRelativeTime(value, locale) : "";

  const copy = (
    step: SetupStep,
  ): { title: string; body: string; actions: SetupAction[] } => {
    switch (step.id) {
      case "create":
        return {
          title: t("home.setup.create.title"),
          body: step.done
            ? t("home.setup.create.done", { name })
            : t("home.setup.create.todo"),
          actions: step.done
            ? []
            : [
                {
                  href: paths.agents.new,
                  label: t("home.setup.create.action"),
                },
              ],
        };
      case "knowledge":
        return {
          title: t("home.setup.knowledge.title"),
          body:
            step.state === "todo"
              ? t("home.setup.knowledge.todo")
              : step.state === "needs-knowledge"
                ? t("home.setup.knowledge.needsKnowledge", { name })
                : step.state === "processing"
                  ? t("home.setup.knowledge.processing", { name })
                  : t("home.setup.knowledge.done", { name }),
          actions:
            step.state === "needs-knowledge" && agent
              ? [
                  {
                    href: paths.agents.knowledge(agent.id),
                    label: t("home.setup.knowledge.action"),
                  },
                ]
              : [],
        };
      case "preview":
        return {
          title: t("home.setup.preview.title"),
          body: step.done
            ? t("home.setup.preview.done")
            : t("home.setup.preview.todo"),
          actions:
            !step.done && agent
              ? [
                  {
                    href: paths.agents.detail(agent.id),
                    label: t("home.setup.preview.action"),
                  },
                ]
              : [],
        };
      case "live":
        return {
          title: t("home.setup.live.title"),
          body:
            step.state === "done"
              ? setup.widgetOrigin
                ? t("home.setup.live.done", {
                    host: isolate(embedDomain(setup.widgetOrigin)),
                  })
                : t("home.setup.live.doneVisitor", {
                    when: since(setup.widgetSeenAt),
                  })
              : step.state === "waiting"
                ? t("home.setup.live.waiting")
                : t("home.setup.live.todo"),
          actions:
            step.state === "waiting" && agent
              ? [
                  {
                    href: paths.agents.deploy(agent.id),
                    label: t("home.setup.live.embedAction"),
                  },
                ]
              : step.state === "todo" && agent
                ? [
                    {
                      href: `${paths.agents.new}?step=live&agent=${agent.id}`,
                      label: t("home.setup.live.action"),
                    },
                  ]
                : [],
        };
      case "conversation":
        return {
          title: t("home.setup.conversation.title"),
          body:
            step.state === "done"
              ? t("home.setup.conversation.done", {
                  when: since(setup.firstConversationAt),
                })
              : step.state === "waiting"
                ? t("home.setup.conversation.waiting")
                : t("home.setup.conversation.todo"),
          actions: [],
        };
      case "whatsapp":
        return {
          title: t("home.setup.whatsapp.title"),
          body:
            step.state === "done"
              ? t("home.setup.whatsapp.done")
              : step.state === "waiting"
                ? t("home.setup.whatsapp.waiting")
                : t("home.setup.whatsapp.todo"),
          actions:
            step.state === "todo" && agent
              ? [
                  {
                    href: paths.agents.channels(agent.id),
                    label: t("home.setup.whatsapp.action"),
                  },
                ]
              : [],
        };
    }
  };

  // The first unfinished required step gets the primary button.
  const next = steps.find((step) => !step.done && !step.optional)?.id;

  return (
    <Card data-testid="home-setup">
      <CardHeader className="gap-1 space-y-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t("home.setup.title")}</h2>
          <div className="flex items-center gap-2">
            <p className="text-muted-foreground text-sm tabular-nums">
              {progressLabel}
            </p>
            <SetupHideButton
              label={t("home.setup.hide")}
              description={t("home.setup.hideLabel")}
            />
          </div>
        </div>
        <Progress
          value={progress.done}
          max={progress.total}
          aria-label={t("home.setup.title")}
          aria-valuetext={progressLabel}
          className="mt-2"
        />
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col gap-4">
          {steps.map((step, index) => {
            const { title, body, actions } = copy(step);
            return (
              <li
                key={step.id}
                data-step={step.id}
                aria-current={step.id === next ? "step" : undefined}
                data-done={step.done}
                data-state={step.state}
                className="flex gap-3"
              >
                <span
                  aria-hidden
                  className={
                    step.done
                      ? "bg-success/12 text-success flex size-6 flex-none items-center justify-center rounded-full"
                      : step.optional
                        ? "text-muted-foreground flex size-6 flex-none items-center justify-center rounded-full border border-dashed"
                        : "text-muted-foreground flex size-6 flex-none items-center justify-center rounded-full border text-sm font-medium tabular-nums"
                  }
                >
                  {step.done ? (
                    <Icons.Check className="size-4" />
                  ) : step.optional ? (
                    <Icons.Plus className="size-4" />
                  ) : (
                    formatCount(index + 1, locale)
                  )}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <h3 className="text-sm font-medium">
                    {title}
                    {step.optional && (
                      <span className="text-muted-foreground font-normal">
                        {" "}
                        · {t("home.setup.optional")}
                      </span>
                    )}
                    <span className="sr-only">
                      {" "}
                      (
                      {step.done
                        ? t("home.setup.done")
                        : t("home.setup.notDone")}
                      )
                    </span>
                  </h3>
                  {/* Show context for the next task and for states that report actual progress. */}
                  {(step.id === next ||
                    step.state !== "todo" ||
                    step.optional) && (
                    <p
                      className="text-muted-foreground text-sm"
                      data-volatile={step.done || undefined}
                    >
                      {body}
                    </p>
                  )}
                  {actions.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {actions.map((action, actionIndex) => (
                        <Button
                          key={action.href}
                          size="sm"
                          variant={
                            step.id === next && actionIndex === 0
                              ? "default"
                              : "outline"
                          }
                          nativeButton={false}
                          render={<TurboLink href={action.href} />}
                        >
                          {action.label}
                          <Icons.ArrowRight className="rtl:-scale-x-100" />
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}
