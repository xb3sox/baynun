import { queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

import { openGooglePicker } from "./google-picker";

/** The knowledge connectors (issue #513), as the API names them. */
export const CONNECTORS = ["notion", "googleDrive"] as const;
export type Connector = (typeof CONNECTORS)[number];

/** The `?<flag>=connected` the OAuth callback adds on the way back. */
export const RETURN_FLAG: Record<Connector, string> = {
  notion: "notion",
  googleDrive: "google_drive",
};

/** How often what is imported can be read again. */
export const IMPORT_SCHEDULES = ["manual", "daily", "weekly"] as const;
export type ImportSchedule = (typeof IMPORT_SCHEDULES)[number];

/** Items one import request takes (the API's limit). */
export const MAX_ITEMS_PER_IMPORT = 20;

/** One page or file the owner can pick. */
export interface ConnectorItem {
  id: string;
  name: string;
  isFolder: boolean;
}

interface ImportOutcome {
  results: { status: string }[];
  /** Folder files left for a later import (over the per-import limit). */
  skipped: number;
}

const notionRoute = () => api.organizations[":id"].integrations.notion;
const driveRoute = () => api.organizations[":id"].integrations["google-drive"];

/**
 * Status, list, import and disconnect, per connector. A connector whose
 * flag is off reports `available: false` (it is not shown) and answers 404
 * on every other route.
 */
export function connectorApi(connector: Connector, orgId: string) {
  const param = { id: orgId };
  if (connector === "notion") {
    return {
      status: async () => ({
        ...(await unwrap(notionRoute().$get({ param }))),
        needsReconnect: false,
      }),
      authorize: (returnPath: string) =>
        unwrap(notionRoute().authorize.$post({ param, json: { returnPath } })),
      list: async (): Promise<ConnectorItem[]> => {
        const { pages } = await unwrap(notionRoute().pages.$get({ param }));
        return pages.map((page) => ({
          id: page.id,
          name: page.title,
          isFolder: false,
        }));
      },
      pick: null,
      import: async (input: {
        agentId: string;
        ids: string[];
        syncSchedule: ImportSchedule;
      }): Promise<ImportOutcome> => {
        const { results } = await unwrap(
          notionRoute().import.$post({
            param,
            json: {
              agentId: input.agentId,
              pageIds: input.ids,
              syncSchedule: input.syncSchedule,
            },
          }),
        );
        return { results, skipped: 0 };
      },
      disconnect: () => unwrap(notionRoute().$delete({ param })),
    };
  }
  return {
    status: () => unwrap(driveRoute().$get({ param })),
    authorize: (returnPath: string) =>
      unwrap(driveRoute().authorize.$post({ param, json: { returnPath } })),
    list: null,
    /** Google Picker (issue #822): `drive.file` covers only what is picked. */
    pick: async (locale: string): Promise<ConnectorItem[]> =>
      openGooglePicker(await unwrap(driveRoute().picker.$post({ param })), {
        locale,
        maxItems: MAX_ITEMS_PER_IMPORT,
      }),
    import: async (input: {
      agentId: string;
      ids: string[];
      folderId?: string;
      syncSchedule: ImportSchedule;
    }): Promise<ImportOutcome> => {
      return unwrap(
        driveRoute().import.$post({
          param,
          json: {
            agentId: input.agentId,
            fileIds: input.ids,
            folderId: input.folderId,
            syncSchedule: input.syncSchedule,
          },
        }),
      );
    },
    disconnect: () => unwrap(driveRoute().$delete({ param })),
  };
}

/** The API's error code as a message key the owner can act on. */
export function errorKey(
  error: unknown,
):
  | "agents.sources.connectors.errors.notYours"
  | "agents.sources.connectors.errors.unconfigured"
  | "agents.sources.connectors.errors.reconnect"
  | "agents.sources.connectors.errors.plan"
  | "agents.sources.connectors.errors.generic" {
  if (!(error instanceof RecordsApiError)) {
    return "agents.sources.connectors.errors.generic";
  }
  if (error.code === "google_drive.not_connecting_user") {
    return "agents.sources.connectors.errors.notYours";
  }
  if (error.code === "google_drive.reconnect_required") {
    return "agents.sources.connectors.errors.reconnect";
  }
  if (error.code?.endsWith(".unconfigured")) {
    return "agents.sources.connectors.errors.unconfigured";
  }
  if (
    error.code?.endsWith(".unauthorized") ||
    error.code?.endsWith(".not_connected")
  ) {
    return "agents.sources.connectors.errors.reconnect";
  }
  if (error.status === 402 || error.status === 403) {
    return "agents.sources.connectors.errors.plan";
  }
  return "agents.sources.connectors.errors.generic";
}

/** The dashboard paths the API takes back (`connectorReturnPathSchema`). */
const RETURN_PATH = /^\/dashboard(\/[A-Za-z0-9_-]+)*$/;

/**
 * `/ar/dashboard/...` → `/dashboard/...`: the API keeps dashboard paths, and
 * no query. A path it would refuse (an encoded or unusual segment) falls back
 * to the dashboard, so connecting still works.
 */
export function stripLocale(pathname: string): string {
  const index = pathname.indexOf("/dashboard");
  const path = index >= 0 ? pathname.slice(index) : "/dashboard";
  return RETURN_PATH.test(path) ? path : "/dashboard";
}

/** The connector is off (404) or not this member's to manage (403). */
export function isHiddenStatus(error: unknown): boolean {
  return (
    error instanceof RecordsApiError &&
    (error.status === 404 || error.status === 403)
  );
}

/** Whether one connector is offered here, connected, or asks to reconnect. */
export function connectorStatusQuery(orgId: string, connector: Connector) {
  return queryOptions({
    queryKey: ["knowledge-connector", orgId, connector] as const,
    queryFn: () => connectorApi(connector, orgId).status(),
    // Off (404), or not this member's to manage (403): an answer, not a
    // failure to retry.
    retry: (count, error) => !isHiddenStatus(error) && count < 2,
  });
}
