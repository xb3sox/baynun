import { useQueries } from "@tanstack/react-query";

import { agents } from "~/modules/agents/lib/api";
import { contacts } from "~/modules/contacts/lib/api";
import { automation } from "~/modules/inbox/lib/automation-api";

import type { ActivityEvent } from "./api";

type NameOf = (id: string) => string | undefined;

/**
 * Today's name of the things in the log: its entries never carry one (#1076).
 * Each list is read only when an entry needs it; what is gone stays unnamed.
 */
export function useItemNames(
  organizationId: string,
  events: readonly ActivityEvent[],
): NameOf {
  const isNeeded = (type: string) =>
    events.some((event) => event.resourceType === type);
  const lists = useQueries({
    queries: [
      {
        ...contacts.queries.segments(organizationId),
        enabled: isNeeded("contact_segment"),
      },
      {
        ...contacts.queries.fields(organizationId),
        enabled: isNeeded("contact_field"),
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
  return (id) => names.get(id);
}
