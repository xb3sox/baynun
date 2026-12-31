import {
  infiniteQueryOptions,
  mutationOptions,
  queryOptions,
} from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

import type { ContactFilter } from "./state";
import type { ContactFieldDef } from "./types";

const KEY = "contacts";
const LIST_LIMIT = 25;

const route = (organizationId: string) => ({
  param: { id: organizationId },
});

/** Coming back from a contact later still finds the rows it was opened from. */
const LIST_KEPT_MS = 30 * 60 * 1000;

/** The list query: a saved segment as it is, or a filter. */
export interface ContactListParams {
  segmentId: string | undefined;
  filter: ContactFilter;
}

function listQuery(params: ContactListParams) {
  return {
    ...(params.segmentId ? { segmentId: params.segmentId } : {}),
    ...(Object.keys(params.filter).length > 0
      ? { filter: JSON.stringify(params.filter) }
      : {}),
  };
}

const queries = {
  list: (organizationId: string, params: ContactListParams) =>
    infiniteQueryOptions({
      queryKey: [KEY, organizationId, "list", params],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        unwrap(
          api.organizations[":id"].contacts.$get({
            ...route(organizationId),
            query: {
              ...listQuery(params),
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: String(LIST_LIMIT),
            },
          }),
        ),
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      gcTime: LIST_KEPT_MS,
    }),
  detail: (organizationId: string, contactId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "detail", contactId],
      // A missing contact stays missing: say so at once.
      retry: (failures, error) =>
        !(error instanceof RecordsApiError && error.status < 500) &&
        failures < 2,
      queryFn: () =>
        unwrap(
          api.organizations[":id"].contacts[":contactId"].$get({
            param: { id: organizationId, contactId },
          }),
        ).then((res) => res.contact),
    }),
  duplicates: (organizationId: string, contactId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "duplicates", contactId],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].contacts[":contactId"].duplicates.$get({
            param: { id: organizationId, contactId },
          }),
        ).then((res) => res.contacts),
    }),
  fields: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "fields"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].contacts.fields.$get(route(organizationId)),
        ).then((res) => res.fields),
    }),
  segments: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "segments"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].contacts.segments.$get(
            route(organizationId),
          ),
        ).then((res) => res.segments),
    }),
};

export interface ContactPatch {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  customFields?: Record<string, string | null>;
}

export interface FieldInput {
  key: string;
  label: string;
  type: "text" | "number" | "date" | "select";
  options: string[];
}

/** The key and the type of a field never change. */
interface FieldPatch {
  label?: string;
  options?: string[];
  position?: number;
}

const patchField = ({
  organizationId,
  fieldId,
  patch,
}: {
  organizationId: string;
  fieldId: string;
  patch: FieldPatch;
}) =>
  unwrap(
    api.organizations[":id"].contacts.fields[":fieldId"].$patch({
      param: { id: organizationId, fieldId },
      json: patch,
    }),
  );

const mutations = {
  update: mutationOptions({
    mutationKey: [KEY, "update"],
    mutationFn: ({
      organizationId,
      contactId,
      patch,
    }: {
      organizationId: string;
      contactId: string;
      patch: ContactPatch;
    }) =>
      unwrap(
        api.organizations[":id"].contacts[":contactId"].$patch({
          param: { id: organizationId, contactId },
          json: patch,
        }),
      ).then((res) => res.contact),
  }),
  addNote: mutationOptions({
    mutationKey: [KEY, "addNote"],
    mutationFn: ({
      organizationId,
      contactId,
      body,
    }: {
      organizationId: string;
      contactId: string;
      body: string;
    }) =>
      unwrap(
        api.organizations[":id"].contacts[":contactId"].notes.$post({
          param: { id: organizationId, contactId },
          json: { body },
        }),
      ),
  }),
  deleteNote: mutationOptions({
    mutationKey: [KEY, "deleteNote"],
    mutationFn: ({
      organizationId,
      contactId,
      noteId,
    }: {
      organizationId: string;
      contactId: string;
      noteId: string;
    }) =>
      unwrap(
        api.organizations[":id"].contacts[":contactId"].notes[
          ":noteId"
        ].$delete({ param: { id: organizationId, contactId, noteId } }),
      ),
  }),
  deleteMemory: mutationOptions({
    mutationKey: [KEY, "deleteMemory"],
    mutationFn: ({
      organizationId,
      contactId,
      memoryId,
    }: {
      organizationId: string;
      contactId: string;
      memoryId: string;
    }) =>
      unwrap(
        api.organizations[":id"].contacts[":contactId"].memory[
          ":memoryId"
        ].$delete({ param: { id: organizationId, contactId, memoryId } }),
      ),
  }),
  /** Forgets everything the agent remembers about one contact. */
  deleteAllMemory: mutationOptions({
    mutationKey: [KEY, "deleteAllMemory"],
    mutationFn: ({
      organizationId,
      contactId,
    }: {
      organizationId: string;
      contactId: string;
    }) =>
      unwrap(
        api.organizations[":id"].contacts[":contactId"].memory.$delete({
          param: { id: organizationId, contactId },
        }),
      ),
  }),
  merge: mutationOptions({
    mutationKey: [KEY, "merge"],
    mutationFn: ({
      organizationId,
      contactId,
      sourceContactId,
    }: {
      organizationId: string;
      contactId: string;
      sourceContactId: string;
    }) =>
      unwrap(
        api.organizations[":id"].contacts[":contactId"].merge.$post({
          param: { id: organizationId, contactId },
          json: { sourceContactId },
        }),
      ).then((res) => res.contact),
  }),
  createField: mutationOptions({
    mutationKey: [KEY, "createField"],
    mutationFn: ({
      organizationId,
      field,
    }: {
      organizationId: string;
      field: FieldInput;
    }) =>
      unwrap(
        api.organizations[":id"].contacts.fields.$post({
          ...route(organizationId),
          json: field,
        }),
      ),
  }),
  updateField: mutationOptions({
    mutationKey: [KEY, "updateField"],
    mutationFn: patchField,
  }),
  /** Saves the order the fields are given in. */
  orderFields: mutationOptions({
    mutationKey: [KEY, "orderFields"],
    mutationFn: async ({
      organizationId,
      fields,
    }: {
      organizationId: string;
      fields: readonly ContactFieldDef[];
    }) => {
      for (const [position, field] of fields.entries()) {
        if (field.position === position) continue;
        await patchField({
          organizationId,
          fieldId: field.id,
          patch: { position },
        });
      }
    },
  }),
  deleteField: mutationOptions({
    mutationKey: [KEY, "deleteField"],
    mutationFn: ({
      organizationId,
      fieldId,
    }: {
      organizationId: string;
      fieldId: string;
    }) =>
      unwrap(
        api.organizations[":id"].contacts.fields[":fieldId"].$delete({
          param: { id: organizationId, fieldId },
        }),
      ),
  }),
  createSegment: mutationOptions({
    mutationKey: [KEY, "createSegment"],
    mutationFn: ({
      organizationId,
      name,
      filter,
    }: {
      organizationId: string;
      name: string;
      filter: ContactFilter;
    }) =>
      unwrap(
        api.organizations[":id"].contacts.segments.$post({
          ...route(organizationId),
          json: { name, filter },
        }),
      ).then((res) => res.segment),
  }),
  updateSegment: mutationOptions({
    mutationKey: [KEY, "updateSegment"],
    mutationFn: ({
      organizationId,
      segmentId,
      patch,
    }: {
      organizationId: string;
      segmentId: string;
      patch: { name?: string; filter?: ContactFilter };
    }) =>
      unwrap(
        api.organizations[":id"].contacts.segments[":segmentId"].$patch({
          param: { id: organizationId, segmentId },
          json: patch,
        }),
      ).then((res) => res.segment),
  }),
  deleteSegment: mutationOptions({
    mutationKey: [KEY, "deleteSegment"],
    mutationFn: ({
      organizationId,
      segmentId,
    }: {
      organizationId: string;
      segmentId: string;
    }) =>
      unwrap(
        api.organizations[":id"].contacts.segments[":segmentId"].$delete({
          param: { id: organizationId, segmentId },
        }),
      ),
  }),
  import: mutationOptions({
    mutationKey: [KEY, "import"],
    mutationFn: ({
      organizationId,
      csv,
      dryRun,
    }: {
      organizationId: string;
      csv: string;
      dryRun: boolean;
    }) =>
      unwrap(
        api.organizations[":id"].contacts.import.$post({
          ...route(organizationId),
          json: { csv, dryRun },
        }),
      ),
  }),
  export: mutationOptions({
    mutationKey: [KEY, "export"],
    mutationFn: async ({
      organizationId,
      params,
    }: {
      organizationId: string;
      params: ContactListParams;
    }) => {
      const res = await api.organizations[":id"].contacts.export.$get({
        ...route(organizationId),
        query: listQuery(params),
      });
      if (!res.ok) {
        const error = ((await res.json().catch(() => null)) ?? {}) as {
          code?: string;
          message?: string;
        };
        throw new RecordsApiError(
          res.status,
          error.code,
          error.message ?? `Request failed (${res.status})`,
        );
      }
      const disposition = res.headers.get("content-disposition") ?? "";
      return {
        blob: await res.blob(),
        filename: /filename="([^"]+)"/.exec(disposition)?.[1] ?? "contacts.csv",
        truncated: res.headers.get("x-export-truncated") === "1",
      };
    },
  }),
};

export const contacts = {
  queries,
  mutations,
  key: (organizationId: string) => [KEY, organizationId],
};
