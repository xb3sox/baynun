import { logger, safeErrorSummary } from "@workspace/shared/logger";
import { deleteObject, listObjects } from "@workspace/storage/server";

/** How long an exported audit file is kept (#996). */
export const AUDIT_EXPORT_RETENTION_DAYS = 365;

const AUDIT_EXPORT_PREFIX = "audit-exports/";

/**
 * Where `purgeWorkspaceAuditEvents` stores a file: one folder per workspace,
 * named by its ISO time with ":" and "." as "-". `EXPORT_PATH` reads it back.
 */
export const auditExportPath = (workspaceId: string, exportedAt: string) =>
  `${AUDIT_EXPORT_PREFIX}${workspaceId}/${exportedAt.replace(/[:.]/g, "-")}.json`;

const EXPORT_PATH =
  /^audit-exports\/[^/]+\/(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)\.json$/;

interface AuditExportStorage {
  list: (prefix: string) => Promise<string[]>;
  remove: (path: string) => Promise<void>;
}

const storage: AuditExportStorage = {
  list: async (prefix) => (await listObjects({ prefix })).paths,
  remove: (path) => deleteObject({ path }),
};

/** When the file was exported, from its name; null for any other object. */
const exportTime = (path: string): number | null => {
  const match = EXPORT_PATH.exec(path);
  if (!match) return null;
  const [, hour, minute, second, millisecond] = match;
  const time = Date.parse(`${hour}:${minute}:${second}.${millisecond}`);
  return Number.isNaN(time) ? null : time;
};

/**
 * Deletes audit exports older than the retention period. Works from the file
 * names alone, so it also covers workspaces that no longer exist. An object
 * whose name does not say when it was exported is left alone. Tries every
 * file, then throws if one failed: the next pass retries it.
 */
export const deleteExpiredAuditExports = async (
  now = new Date(),
  { list, remove }: AuditExportStorage = storage,
): Promise<number> => {
  const cutoff = now.getTime() - AUDIT_EXPORT_RETENTION_DAYS * 86_400_000;
  const expired = (await list(AUDIT_EXPORT_PREFIX)).filter((path) => {
    const time = exportTime(path);
    return time !== null && time < cutoff;
  });

  const errors: unknown[] = [];
  for (const path of expired) {
    try {
      await remove(path);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    // The worker logs only an error's name, so the counts are logged here.
    logger.warn(
      {
        failed: errors.length,
        expired: expired.length,
        ...safeErrorSummary(errors[0]),
      },
      "Some expired audit exports were not deleted",
    );
    throw new Error(
      `${errors.length} of ${expired.length} expired audit exports were not deleted`,
      { cause: errors[0] },
    );
  }
  return expired.length;
};
