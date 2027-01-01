/**
 * The "get your agent live" checklist, derived from the overview's real setup
 * data (no stored progress). Pure, so the step rules are unit-tested.
 *
 * Five steps (docs/archive/audit/05-copy-marketing.md 3.3 and issue #77): create,
 * add a source, test, publish, the first real conversation; then WhatsApp as
 * an optional extra.
 */

import type { MemberRole } from "@workspace/auth";
import type { pathsConfig } from "~/config/paths";

export interface SetupData {
  agentCount: number;
  agent: { id: string; name: string } | null;
  /** Sources of the setup agent: ready to answer from, or still processing. */
  knowledge: { ready: number; processing: number };
  previewed: boolean;
  published: boolean;
  /** When a visitor last started a conversation through the widget. */
  widgetSeenAt: string | null;
  /** Where the widget last loaded from (an allowed site), if it ever did. */
  widgetOrigin: string | null;
  /** When the first real (non-playground) conversation started. */
  firstConversationAt: string | null;
  /** A live (non-test) WhatsApp number answered by the setup agent. */
  whatsappConnected: boolean;
}

export type StepId =
  | "create"
  | "knowledge"
  | "preview"
  | "live"
  | "conversation"
  | "whatsapp";

/**
 * `done` drives the check mark; `state` picks the copy:
 * - create: todo (no agent) | done
 * - knowledge: todo (no agent yet) | needs-knowledge (no usable source) |
 *   processing (sources still being read) | done (a ready source)
 * - preview: todo | done (a playground conversation exists)
 * - live: todo (not published) | done (its chat link answers from then on)
 * - conversation: todo (not published) | waiting (published) | done (a
 *   customer started one on any real channel)
 * - whatsapp (optional): todo | waiting (connected; agent not published) |
 *   done
 */
export interface SetupStep {
  id: StepId;
  done: boolean;
  /** Not counted in the progress and not needed to finish. */
  optional: boolean;
  state: "todo" | "needs-knowledge" | "processing" | "waiting" | "done";
}

export function setupSteps(setup: SetupData): SetupStep[] {
  const hasAgent = setup.agentCount > 0;
  const hasKnowledge = setup.knowledge.ready > 0;
  const talked = setup.firstConversationAt !== null;
  const onWhatsApp = setup.published && setup.whatsappConnected;
  return [
    {
      id: "create",
      done: hasAgent,
      optional: false,
      state: hasAgent ? "done" : "todo",
    },
    {
      id: "knowledge",
      done: hasKnowledge,
      optional: false,
      state: !hasAgent
        ? "todo"
        : hasKnowledge
          ? "done"
          : setup.knowledge.processing > 0
            ? "processing"
            : "needs-knowledge",
    },
    {
      id: "preview",
      done: setup.previewed,
      optional: false,
      state: setup.previewed ? "done" : "todo",
    },
    {
      id: "live",
      done: setup.published,
      optional: false,
      state: setup.published ? "done" : "todo",
    },
    {
      id: "conversation",
      done: talked,
      optional: false,
      state: talked ? "done" : setup.published ? "waiting" : "todo",
    },
    {
      id: "whatsapp",
      done: onWhatsApp,
      optional: true,
      state: onWhatsApp ? "done" : setup.whatsappConnected ? "waiting" : "todo",
    },
  ];
}

/** Done and total over the required steps (WhatsApp is not counted). */
export function setupProgress(steps: readonly SetupStep[]) {
  const required = steps.filter((step) => !step.optional);
  return {
    done: required.filter((step) => step.done).length,
    total: required.length,
  };
}

/** The checklist shows until every required step is done, then disappears. */
export function setupComplete(steps: readonly SetupStep[]) {
  return steps.every((step) => step.optional || step.done);
}

/** What to do now. Nobody can hurry a source that is still being read. */
export function nextStep(steps: readonly SetupStep[]): SetupStep | undefined {
  const open = steps.filter((step) => !step.done && !step.optional);
  return open.find((step) => step.state !== "processing") ?? open[0];
}

/** Where a step is done, or null while it waits for something else. */
export function stepHref(
  step: SetupStep,
  agentId: string | undefined,
  paths: ReturnType<typeof pathsConfig.dashboard.organization>,
  setupPath: string,
): string | null {
  if (step.done) return null;
  if (step.id === "create") return setupPath;
  if (!agentId) return null;
  switch (step.id) {
    case "knowledge":
      return step.state === "processing"
        ? null
        : paths.agents.knowledge(agentId);
    case "preview":
    case "live":
      return `${setupPath}?step=${step.id}&agent=${agentId}`;
    case "conversation":
      return step.state === "waiting" ? paths.agents.deploy(agentId) : null;
    case "whatsapp":
      return step.state === "todo" ? paths.agents.channels(agentId) : null;
  }
}

/** Who has to do a step instead of this person; null when they can. */
export function stepBlocker(
  id: StepId,
  role: MemberRole,
): "admin" | "owner" | null {
  if (role === "owner") return null;
  if (id === "live") return "owner";
  return role === "member" ? "admin" : null;
}
