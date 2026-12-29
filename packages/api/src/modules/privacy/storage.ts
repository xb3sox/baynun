import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";
import { deleteObject, listObjects } from "@workspace/storage/server";

import { AVATAR_PATH_PREFIX } from "../../lib/avatar";

/** Deletes run this many at a time. */
const DELETE_CONCURRENCY = 8;

/**
 * Every object prefix that holds one workspace's files (issue #76):
 * knowledge uploads (`knowledge/router.ts`), chat attachments
 * (`chat/attachments.ts`) and the workspace logo (`lib/avatar.ts`).
 * `audit-exports/<id>/` is deliberately absent: the audit record outlives the
 * workspace. The worker deletes each file after its retention period
 * (`audit/retention.ts`).
 */
export const workspaceStoragePrefixes = (workspaceId: string): string[] => [
  `${workspaceId}/sources/`,
  `workspaces/${workspaceId}/`,
  `${AVATAR_PATH_PREFIX}/${workspaceId}/`,
];

/** The folder of one agent's knowledge uploads. */
export const agentSourcesPrefix = (
  workspaceId: string,
  agentId: string,
): string => `${workspaceId}/sources/${agentId}/`;

/** The folder of one conversation's attachments. */
export const conversationStoragePrefix = (
  workspaceId: string,
  conversationId: string,
): string => `workspaces/${workspaceId}/conversations/${conversationId}/`;

/** The paths that lie under one of `prefixes` (a row's path is not trusted). */
export const pathsWithin = (
  paths: (string | null)[],
  prefixes: string[],
): string[] =>
  paths.filter(
    (path): path is string =>
      path !== null && prefixes.some((prefix) => path.startsWith(prefix)),
  );

/**
 * Deletes every object under `prefixes` plus `paths` (which the caller has
 * already proven are the tenant's). Lists first, so objects with no row (an
 * earlier best-effort delete that failed) go too. Tries every object, then
 * throws 502 if any delete failed; deleting a missing object succeeds, so a
 * retry is safe. Returns how many objects were deleted.
 */
export async function purgeStoredObjects(input: {
  prefixes: string[];
  paths?: string[];
}): Promise<number> {
  const targets = new Set(input.paths ?? []);
  try {
    for (const prefix of input.prefixes) {
      const { paths } = await listObjects({ prefix });
      for (const path of paths) targets.add(path);
    }
  } catch (error) {
    throw storageFailure(error, "list");
  }

  const queue = [...targets];
  let failed = 0;
  let firstError: unknown = null;
  for (let index = 0; index < queue.length; index += DELETE_CONCURRENCY) {
    const results = await Promise.allSettled(
      queue
        .slice(index, index + DELETE_CONCURRENCY)
        .map((path) => deleteObject({ path })),
    );
    for (const result of results) {
      if (result.status === "rejected") {
        failed += 1;
        firstError ??= result.reason;
      }
    }
  }
  if (failed > 0) {
    throw storageFailure(firstError, "delete", failed);
  }
  return queue.length;
}

/**
 * After the rows are gone: deletes what an upload racing the erase may have
 * added under `prefixes`, or left at `paths`. Best effort, logged; the rows decided the outcome.
 */
export async function sweepStoredObjects(
  prefixes: string[],
  context: Record<string, unknown>,
  paths: string[] = [],
): Promise<void> {
  if (prefixes.length === 0 && paths.length === 0) return;
  try {
    await purgeStoredObjects({ prefixes, paths });
  } catch (error) {
    logger.warn(
      {
        ...context,
        prefixes,
        error: error instanceof Error ? error.message : String(error),
      },
      "Post-erase storage sweep failed; objects may remain under these prefixes",
    );
  }
}

function storageFailure(
  error: unknown,
  step: "list" | "delete",
  failed?: number,
): HttpException {
  logger.warn(
    {
      step,
      failed,
      error: error instanceof Error ? error.message : String(error),
    },
    "Erase could not delete stored objects",
  );
  return new HttpException(HttpStatusCode.BAD_GATEWAY, {
    code: "privacy.storage_erase_failed",
    message:
      "Some stored files could not be deleted, so no records were erased. Try again.",
  });
}
