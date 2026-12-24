import { describe, expect, it, vi } from "vitest";

const realStorage = vi.hoisted(() => ({
  deleteObject: vi.fn<(input: { path: string }) => Promise<void>>(),
  listObjects:
    vi.fn<(input: { prefix: string }) => Promise<{ paths: string[] }>>(),
}));
vi.mock("@workspace/storage/server", () => realStorage);

import { logger } from "@workspace/shared/logger";

import {
  AUDIT_EXPORT_RETENTION_DAYS,
  auditExportPath,
  deleteExpiredAuditExports,
} from "./retention";

const NOW = new Date("2027-06-01T12:00:00.000Z");
const DAY = 86_400_000;

const exportPath = (workspaceId: string, ms: number) =>
  auditExportPath(workspaceId, new Date(ms).toISOString());

const fakeStorage = (paths: string[], failing: string[] = []) => {
  const objects = new Set(paths);
  return {
    objects,
    list: (prefix: string) =>
      Promise.resolve([...objects].filter((path) => path.startsWith(prefix))),
    remove: (path: string) => {
      if (failing.includes(path)) return Promise.reject(new Error("down"));
      objects.delete(path);
      return Promise.resolve();
    },
  };
};

const cutoff = NOW.getTime() - AUDIT_EXPORT_RETENTION_DAYS * DAY;

describe("audit export retention (#996)", () => {
  it("deletes only files past the period, whichever workspace they were for", async () => {
    const old = exportPath("gone-workspace", cutoff - 1);
    const older = exportPath("other-workspace", cutoff - 100 * DAY);
    const onCutoff = exportPath("gone-workspace", cutoff);
    const recent = exportPath("gone-workspace", NOW.getTime() - DAY);
    const store = fakeStorage([old, older, onCutoff, recent]);

    expect(await deleteExpiredAuditExports(NOW, store)).toBe(2);
    expect([...store.objects]).toEqual([onCutoff, recent]);
  });

  it("leaves objects whose name does not say when they were exported", async () => {
    const paths = [
      "audit-exports/ws/earlier.json",
      "audit-exports/ws/2020-99-99T00-00-00-000Z.json",
      "audit-exports/ws/nested/2020-01-01T00-00-00-000Z.json",
      "audit-exports/ws/2020-01-01T00-00-00-000Z.json.bak",
      "ws/sources/2020-01-01T00-00-00-000Z.json",
    ];
    const store = fakeStorage(paths);

    expect(await deleteExpiredAuditExports(NOW, store)).toBe(0);
    expect([...store.objects]).toEqual(paths);
  });

  it("tries every file, then reports the ones that failed", async () => {
    const stuck = exportPath("a", cutoff - 2 * DAY);
    const fine = exportPath("b", cutoff - DAY);
    const store = fakeStorage([stuck, fine], [stuck]);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    await expect(deleteExpiredAuditExports(NOW, store)).rejects.toThrow(
      "1 of 2 expired audit exports were not deleted",
    );
    expect([...store.objects]).toEqual([stuck]);
    expect(warn).toHaveBeenCalledWith(
      { failed: 1, expired: 2, errorName: "Error" },
      expect.any(String),
    );
    warn.mockRestore();
  });

  it("uses the workspace storage by default, under the export folder only", async () => {
    const old = exportPath("gone-workspace", cutoff - DAY);
    const recent = exportPath("gone-workspace", NOW.getTime() - DAY);
    realStorage.listObjects.mockResolvedValue({ paths: [old, recent] });
    realStorage.deleteObject.mockResolvedValue(undefined);

    expect(await deleteExpiredAuditExports(NOW)).toBe(1);
    expect(realStorage.listObjects).toHaveBeenCalledWith({
      prefix: "audit-exports/",
    });
    expect(realStorage.deleteObject.mock.calls).toEqual([[{ path: old }]]);
  });
});
