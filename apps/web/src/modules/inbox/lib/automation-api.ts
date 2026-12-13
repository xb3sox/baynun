import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";

import { unwrap } from "./api";

import type {
  AutomationAction,
  AutomationCondition,
  RuleEvent,
} from "./automation";

const KEY = "inbox";

const route = () => api.organizations[":id"].automation;

interface RuleBody {
  name: string;
  event: RuleEvent;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  enabled: boolean;
}

interface MacroBody {
  name: string;
  actions: AutomationAction[];
}

/** Inbox automation rules and macros (issue #479). */
export const automation = {
  key: (organizationId: string) => [KEY, organizationId, "automation"],
  queries: {
    rules: (organizationId: string) =>
      queryOptions({
        queryKey: [KEY, organizationId, "automation", "rules"],
        queryFn: () =>
          unwrap(route().rules.$get({ param: { id: organizationId } })),
      }),
    runs: (organizationId: string, ruleId: string) =>
      queryOptions({
        queryKey: [KEY, organizationId, "automation", "runs", ruleId],
        queryFn: () =>
          unwrap(
            route().rules[":ruleId"].runs.$get({
              param: { id: organizationId, ruleId },
              query: { limit: "50" },
            }),
          ),
      }),
    macros: (organizationId: string) =>
      queryOptions({
        queryKey: [KEY, organizationId, "automation", "macros"],
        queryFn: () =>
          unwrap(route().macros.$get({ param: { id: organizationId } })),
        staleTime: 60_000,
      }),
  },
  mutations: {
    createRule: mutationOptions({
      mutationKey: [KEY, "automation", "create-rule"],
      mutationFn: ({
        organizationId,
        ...json
      }: RuleBody & { organizationId: string }) =>
        unwrap(route().rules.$post({ param: { id: organizationId }, json })),
    }),
    updateRule: mutationOptions({
      mutationKey: [KEY, "automation", "update-rule"],
      mutationFn: ({
        organizationId,
        ruleId,
        ...json
      }: Partial<RuleBody> & { organizationId: string; ruleId: string }) =>
        unwrap(
          route().rules[":ruleId"].$patch({
            param: { id: organizationId, ruleId },
            json,
          }),
        ),
    }),
    deleteRule: mutationOptions({
      mutationKey: [KEY, "automation", "delete-rule"],
      mutationFn: ({
        organizationId,
        ruleId,
      }: {
        organizationId: string;
        ruleId: string;
      }) =>
        unwrap(
          route().rules[":ruleId"].$delete({
            param: { id: organizationId, ruleId },
          }),
        ),
    }),
    createMacro: mutationOptions({
      mutationKey: [KEY, "automation", "create-macro"],
      mutationFn: ({
        organizationId,
        ...json
      }: MacroBody & { organizationId: string }) =>
        unwrap(route().macros.$post({ param: { id: organizationId }, json })),
    }),
    updateMacro: mutationOptions({
      mutationKey: [KEY, "automation", "update-macro"],
      mutationFn: ({
        organizationId,
        macroId,
        ...json
      }: Partial<MacroBody> & { organizationId: string; macroId: string }) =>
        unwrap(
          route().macros[":macroId"].$patch({
            param: { id: organizationId, macroId },
            json,
          }),
        ),
    }),
    deleteMacro: mutationOptions({
      mutationKey: [KEY, "automation", "delete-macro"],
      mutationFn: ({
        organizationId,
        macroId,
      }: {
        organizationId: string;
        macroId: string;
      }) =>
        unwrap(
          route().macros[":macroId"].$delete({
            param: { id: organizationId, macroId },
          }),
        ),
    }),
    runMacro: mutationOptions({
      mutationKey: [KEY, "automation", "run-macro"],
      mutationFn: ({
        organizationId,
        macroId,
        conversationId,
      }: {
        organizationId: string;
        macroId: string;
        conversationId: string;
      }) =>
        unwrap(
          route().macros[":macroId"].run.$post({
            param: { id: organizationId, macroId },
            json: { conversationId },
          }),
        ),
    }),
  },
};
