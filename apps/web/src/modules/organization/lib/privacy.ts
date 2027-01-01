import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

/**
 * Client for the workspace privacy API (issue #76,
 * `/api/organizations/:id/privacy`): the data export, the conversation
 * retention window and contact erase.
 */

const KEY = "privacy";

/**
 * The retention choices, shortest first: one of the API's windows in days
 * (`RETENTION_DAY_OPTIONS`; the API refuses any other), or keep conversations
 * (null).
 */
export const RETENTION_OPTIONS = [90, 180, 365, null] as const;

export type RetentionChoice = (typeof RETENTION_OPTIONS)[number];

export interface PrivacyAccess {
  /** One file holds every contact and message: owners only. */
  readonly canExport: boolean;
  /** A shorter window deletes data: owners only. */
  readonly canChangeRetention: boolean;
  readonly canEraseContact: boolean;
}

/** What the role may do, as the privacy API checks it. */
export const privacyAccess = (
  role: string | null | undefined,
): PrivacyAccess => ({
  canExport: role === "owner",
  canChangeRetention: role === "owner",
  canEraseContact: role === "owner" || role === "admin",
});

/**
 * Whether going from `current` to `next` lets the sweep delete conversations
 * it keeps today: turning the sweep on, or a shorter window.
 */
export const shortensRetention = (
  current: RetentionChoice,
  next: RetentionChoice,
): boolean => next !== null && (current === null || next < current);

export type PrivacyErrorKey =
  | "forbidden"
  | "twoFactorRequired"
  | "rateLimited"
  | "notFound"
  | "confirmationMismatch"
  | "storageFailed"
  | "generic";

/** Maps a failed privacy call to its translation key under `errors`. */
export function privacyErrorKey(error: unknown): PrivacyErrorKey {
  if (!(error instanceof RecordsApiError)) return "generic";
  switch (error.code) {
    case "error.twoFactorRequired":
      return "twoFactorRequired";
    case "rate_limit.exceeded":
      return "rateLimited";
    case "privacy.confirmation_mismatch":
      return "confirmationMismatch";
    case "privacy.storage_erase_failed":
      return "storageFailed";
    case "privacy.contact_not_found":
      return "notFound";
  }
  switch (error.status) {
    case 403:
      return "forbidden";
    case 404:
      return "notFound";
    case 429:
      return "rateLimited";
    case 502:
      return "storageFailed";
    default:
      return "generic";
  }
}

const SAFE_FILENAME = /^[\w.-]+\.json$/;

/** The export's file name from `Content-Disposition`, else a dated one. */
export function exportFilename(header: string | null, now = new Date()) {
  const sent = /filename="([^"]+)"/.exec(header ?? "")?.[1];
  return sent && SAFE_FILENAME.test(sent) && !sent.startsWith(".")
    ? sent
    : `baynun-export-${now.toISOString().slice(0, 10)}.json`;
}

const route = () => api.organizations[":id"].privacy;

const queries = {
  retention: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "retention"],
      queryFn: () =>
        unwrap(route().retention.$get({ param: { id: organizationId } })),
    }),
};

const mutations = {
  updateRetention: mutationOptions({
    mutationKey: [KEY, "retention", "update"],
    mutationFn: ({
      organizationId,
      retentionDays,
    }: {
      organizationId: string;
      retentionDays: RetentionChoice;
    }) =>
      unwrap(
        route().retention.$put({
          param: { id: organizationId },
          json: { retentionDays },
        }),
      ),
  }),
  exportWorkspace: mutationOptions({
    mutationKey: [KEY, "export"],
    mutationFn: async ({ organizationId }: { organizationId: string }) => {
      const res = await route().export.$post({
        param: { id: organizationId },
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
      return {
        blob: await res.blob(),
        filename: exportFilename(res.headers.get("content-disposition")),
      };
    },
  }),
  /** The API takes the contact id, repeated, as its confirmation. */
  eraseContact: mutationOptions({
    mutationKey: [KEY, "contact", "erase"],
    mutationFn: ({
      organizationId,
      contactId,
    }: {
      organizationId: string;
      contactId: string;
    }) =>
      unwrap(
        route().contacts[":contactId"].erase.$post({
          param: { id: organizationId, contactId },
          json: { confirm: contactId },
        }),
      ),
  }),
};

export const privacy = { queries, mutations } as const;
