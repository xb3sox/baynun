import { Icons } from "@workspace/ui-web/icons";

import { isolate } from "~/modules/common/records/format";

import { AgentsPausedAction } from "./agents-paused-action";

import type { Overview, T } from "./overview-parts";

/**
 * On Home while the team has an agent switched off: which one, where its
 * messages go, and the way to turn it on. Nothing while all of them reply.
 */
export function AgentsPaused({
  t,
  locale,
  paused,
  isOnlyAgent,
  agentsHref,
}: {
  t: T;
  locale: string;
  paused: Overview["pausedAgents"];
  /** With one agent in the workspace there is no need for its name. */
  isOnlyAgent: boolean;
  agentsHref: string;
}) {
  const [first] = paused;
  if (!first) return null;
  const nameOf = (agent: typeof first) => agent.name || t("agents.defaultName");
  return (
    <section
      data-testid="home-agents-paused"
      className="border-warning/30 bg-warning/8 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-2 text-sm md:px-5"
    >
      <Icons.TriangleAlert
        aria-hidden
        className="text-warning size-4 shrink-0"
      />
      <p className="flex min-h-9 min-w-0 flex-1 items-center text-pretty">
        {paused.length > 1
          ? t("home.agentPaused.several", {
              names: new Intl.ListFormat(locale, { type: "unit" }).format(
                paused.map((agent) => isolate(nameOf(agent))),
              ),
            })
          : isOnlyAgent
            ? t("home.agentPaused.one")
            : t("home.agentPaused.named", { name: isolate(nameOf(first)) })}
      </p>
      <AgentsPausedAction
        agent={
          paused.length === 1 ? { id: first.id, name: nameOf(first) } : null
        }
        agentsHref={agentsHref}
      />
    </section>
  );
}
