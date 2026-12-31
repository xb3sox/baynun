import { useQueries } from "@tanstack/react-query";

import { agents } from "~/modules/agents/lib/api";
import { contacts } from "~/modules/contacts/lib/api";
import { automation } from "~/modules/inbox/lib/automation-api";

import { subjectOf } from "./event";

import type { ActivityEvent } from "./api";

const FIELD = "contact_field";

type NameOf = (id: string) => string | undefined;

/**
 * Today's name of things whose entries came without one: older entries of
 * segments and rules, every entry of an agent, and fields, whose entries say
 * only their key. Each list is read only when an entry needs it. What is gone
 * by now has the name another entry of it gave, if there is one.
 */
export function useItemNames(
  organizationId: string,
  events: readonly ActivityEvent[],
): NameOf {
  const isNeeded = (type: string) =>
    events.some(
      (event) =>
        event.resourceType === type && (type === FIELD || !subjectOf(event)),
    );
  const lists = useQueries({
    queries: [
      {
        ...contacts.queries.segments(organizationId),
        enabled: isNeeded("contact_segment"),
      },
      {
        ...contacts.queries.fields(organizationId),
        enabled: isNeeded(FIELD),
      },
      { ...agents.queries.list(organizationId), enabled: isNeeded("agent") },
      {
        ...automation.queries.rules(organizationId),
        enabled: isNeeded("automation_rule"),
      },
      {
        ...automation.queries.macros(organizationId),
        enabled: isNeeded("inbox_macro"),
      },
    ],
  });
  const [segments, fields, agentList, rules, macros] = lists;
  const names = new Map(
    [
      ...(segments.data ?? []),
      ...(fields.data ?? []).map(({ id, label }) => ({ id, name: label })),
      ...(agentList.data?.agents ?? []),
      ...(rules.data?.rules ?? []),
      ...(macros.data?.macros ?? []),
    ].map(({ id, name }) => [id, name]),
  );
  // Newest first, so the last name it had is the one that stays.
  for (const event of events) {
    const name = subjectOf(event);
    if (name && event.resourceId && !names.has(event.resourceId)) {
      names.set(event.resourceId, name);
    }
  }
  return (id) => names.get(id);
}
