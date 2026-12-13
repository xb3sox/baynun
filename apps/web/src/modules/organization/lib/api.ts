import { mutationOptions, queryOptions } from "@tanstack/react-query";

import {
  getInvitationsResponseSchema,
  getMembersResponseSchema,
} from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";

import { appConfig } from "~/config/app";
import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { authClient } from "~/lib/auth/client";

import type { InferRequestType } from "hono/client";

const KEY = "organization";

const queries = {
  get: (params: { slug: string } | { id: string }) =>
    queryOptions({
      queryKey: [KEY, params],
      queryFn: () =>
        authClient.organization.getOrganization({
          query:
            "id" in params
              ? { organizationId: params.id }
              : { organizationSlug: params.slug },
          fetchOptions: {
            throw: true,
          },
        }),
    }),
  members: {
    getAll: ({
      id,
      ...query
    }: InferRequestType<
      (typeof api.organizations)[":id"]["members"]["$get"]
    >["query"] & { id: string }) =>
      queryOptions({
        queryKey: [...queries.get({ id }).queryKey, "members", query],
        queryFn: () =>
          handle(api.organizations[":id"].members.$get, {
            schema: getMembersResponseSchema,
          })({
            query,
            param: {
              id,
            },
          }),
      }),
    getByUserId: ({
      organizationId,
      userId,
    }: {
      organizationId: string;
      userId: string;
    }) =>
      queryOptions({
        queryKey: [KEY, "members", "by-user-id", { organizationId, userId }],
        queryFn: async () =>
          (
            await authClient.organization.listMembers({
              query: {
                organizationId,
                filterField: "userId",
                filterValue: userId,
                filterOperator: "eq",
              },
              fetchOptions: { throw: true },
            })
          ).members[0] ?? null,
      }),
  },
  invitations: {
    getAll: ({
      id,
      ...query
    }: InferRequestType<
      (typeof api.organizations)[":id"]["invitations"]["$get"]
    >["query"] & { id: string }) =>
      queryOptions({
        queryKey: [...queries.get({ id }).queryKey, "invitations", query],
        queryFn: () =>
          handle(api.organizations[":id"].invitations.$get, {
            schema: getInvitationsResponseSchema,
          })({
            query,
            param: {
              id,
            },
          }),
      }),
  },
  timeZone: (id: string) =>
    queryOptions({
      queryKey: [KEY, "time-zone", id],
      queryFn: () =>
        handle(api.organizations[":id"]["time-zone"].$get)({ param: { id } }),
    }),
  twoFactorPolicy: (id: string) =>
    queryOptions({
      queryKey: [KEY, "two-factor-policy", id],
      queryFn: () =>
        handle(api.organizations[":id"]["two-factor-policy"].$get)({
          param: { id },
        }),
    }),
  canLeave: ({ id, userId }: { id: string; userId: string | undefined }) =>
    queryOptions({
      queryKey: [KEY, "can-leave", id, userId],
      queryFn: () =>
        handle(api.organizations[":id"]["can-leave"].$get)({ param: { id } }),
    }),
  getBlockingAccountDeletion: (userId: string | undefined) =>
    queryOptions({
      queryKey: [KEY, "blocking-account-deletion", userId],
      queryFn: () =>
        handle(api.organizations["blocking-account-deletion"].$get)({}),
    }),
};

const mutations = {
  getSlug: mutationOptions({
    mutationKey: [KEY, "slug"],
    mutationFn: (data: InferRequestType<typeof api.organizations.slug.$get>) =>
      handle(api.organizations.slug.$get)(data),
  }),
  setActive: mutationOptions({
    mutationKey: [KEY, "active"],
    mutationFn: (
      params: Parameters<typeof authClient.organization.setActive>[0],
    ) => authClient.organization.setActive(params),
  }),
  create: mutationOptions({
    mutationKey: [KEY, "create"],
    mutationFn: (
      params: Parameters<typeof authClient.organization.create>[0],
    ) =>
      authClient.organization.create({
        ...params,
        fetchOptions: { throw: true },
      }),
  }),
  update: mutationOptions({
    mutationKey: [KEY, "update"],
    mutationFn: (
      params: Parameters<typeof authClient.organization.update>[0],
    ) => authClient.organization.update(params),
  }),
  updateTimeZone: mutationOptions({
    mutationKey: [KEY, "time-zone", "update"],
    mutationFn: ({ id, timeZone }: { id: string; timeZone: string }) =>
      handle(api.organizations[":id"]["time-zone"].$put)({
        param: { id },
        json: { timeZone },
      }),
  }),
  updateTwoFactorPolicy: mutationOptions({
    mutationKey: [KEY, "two-factor-policy", "update"],
    mutationFn: ({
      id,
      requireTwoFactor,
    }: {
      id: string;
      requireTwoFactor: boolean;
    }) =>
      handle(api.organizations[":id"]["two-factor-policy"].$put)({
        param: { id },
        json: { requireTwoFactor },
      }),
  }),
  delete: mutationOptions({
    mutationKey: [KEY, "delete"],
    mutationFn: (
      params: Parameters<typeof authClient.organization.delete>[0],
    ) => authClient.organization.delete(params),
  }),
  leave: mutationOptions({
    mutationKey: [KEY, "members", "leave"],
    mutationFn: (params: Parameters<typeof authClient.organization.leave>[0]) =>
      authClient.organization.leave(params),
  }),
  members: {
    remove: mutationOptions({
      mutationKey: [KEY, "members", "remove"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.removeMember>[0],
      ) => authClient.organization.removeMember(params),
    }),
    invite: mutationOptions({
      mutationKey: [KEY, "members", "invite"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.inviteMember>[0],
      ) =>
        authClient.organization.inviteMember(params, {
          headers: {
            "x-url": new URL(pathsConfig.auth.join, appConfig.url).toString(),
          },
        }),
    }),
    updateRole: mutationOptions({
      mutationKey: [KEY, "members", "update-role"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.updateMemberRole>[0],
      ) => authClient.organization.updateMemberRole(params),
    }),
  },
  invitations: {
    accept: mutationOptions({
      mutationKey: [KEY, "invitations", "accept"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.acceptInvitation>[0],
      ) => authClient.organization.acceptInvitation(params),
    }),
    reject: mutationOptions({
      mutationKey: [KEY, "invitations", "reject"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.rejectInvitation>[0],
      ) => authClient.organization.rejectInvitation(params),
    }),
    cancel: mutationOptions({
      mutationKey: [KEY, "invitations", "cancel"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.cancelInvitation>[0],
      ) => authClient.organization.cancelInvitation(params),
    }),
    resend: mutationOptions({
      mutationKey: [KEY, "invitations", "resend"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.inviteMember>[0],
      ) =>
        authClient.organization.inviteMember(
          {
            ...params,
            resend: true,
          },
          {
            headers: {
              "x-url": new URL(pathsConfig.auth.join, appConfig.url).toString(),
            },
          },
        ),
    }),
  },
  teams: {
    create: mutationOptions({
      mutationKey: [KEY, "teams", "create"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.createTeam>[0],
      ) => authClient.organization.createTeam(params),
    }),
    update: mutationOptions({
      mutationKey: [KEY, "teams", "update"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.updateTeam>[0],
      ) => authClient.organization.updateTeam(params),
    }),
    remove: mutationOptions({
      mutationKey: [KEY, "teams", "remove"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.removeTeam>[0],
      ) => authClient.organization.removeTeam(params),
    }),
    addMember: mutationOptions({
      mutationKey: [KEY, "teams", "add-member"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.addTeamMember>[0],
      ) => authClient.organization.addTeamMember(params),
    }),
    removeMember: mutationOptions({
      mutationKey: [KEY, "teams", "remove-member"],
      mutationFn: (
        params: Parameters<typeof authClient.organization.removeTeamMember>[0],
      ) => authClient.organization.removeTeamMember(params),
    }),
  },
};

export const organization = {
  queries,
  mutations,
} as const;
