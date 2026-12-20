import { describe, expect, it, vi } from "vitest";

// The real client loads env.client, whose validation fails under the root-only
// env CI tests with; these helpers never call the API.
vi.mock("~/lib/api/client", () => ({ api: {} }));

import { RecordsApiError } from "~/modules/common/records/errors";

import {
  exportFilename,
  privacyAccess,
  privacyErrorKey,
  RETENTION_OPTIONS,
  shortensRetention,
} from "./privacy";

describe("privacyAccess (mirrors the privacy API's role checks)", () => {
  it("lets only the owner export and change retention", () => {
    expect(privacyAccess("owner")).toEqual({
      canExport: true,
      canChangeRetention: true,
      canEraseContact: true,
    });
  });

  it("lets an admin erase a contact but not export or change retention", () => {
    expect(privacyAccess("admin")).toEqual({
      canExport: false,
      canChangeRetention: false,
      canEraseContact: true,
    });
  });

  it.each(["member", null, undefined])("gives %s nothing", (role) => {
    expect(privacyAccess(role)).toEqual({
      canExport: false,
      canChangeRetention: false,
      canEraseContact: false,
    });
  });
});

describe("shortensRetention", () => {
  it("offers the API's windows plus keeping conversations", () => {
    expect(RETENTION_OPTIONS).toEqual([null, 90, 180, 365]);
  });

  it.each([
    [null, 365],
    [null, 90],
    [365, 180],
    [180, 90],
  ] as const)("warns when %s days becomes %s days", (current, next) => {
    expect(shortensRetention(current, next)).toBe(true);
  });

  it.each([
    [90, 180],
    [90, null],
    [365, null],
    [180, 180],
    [null, null],
  ] as const)("does not warn when %s days becomes %s days", (current, next) => {
    expect(shortensRetention(current, next)).toBe(false);
  });
});

const error = (status: number, code?: string) =>
  new RecordsApiError(status, code, "failed");

describe("privacyErrorKey", () => {
  it.each([
    [error(429, "rate_limit.exceeded"), "rateLimited"],
    [error(403, "error.twoFactorRequired"), "twoFactorRequired"],
    [error(403, "error.forbidden"), "forbidden"],
    [error(404, "privacy.contact_not_found"), "notFound"],
    [error(422, "privacy.confirmation_mismatch"), "confirmationMismatch"],
    [error(502, "privacy.storage_erase_failed"), "storageFailed"],
    [error(500), "generic"],
    [new Error("offline"), "generic"],
  ] as const)("maps %o to %s", (input, key) => {
    expect(privacyErrorKey(input)).toBe(key);
  });
});

describe("exportFilename", () => {
  it("uses the file name the API sent", () => {
    expect(
      exportFilename(
        'attachment; filename="baynun-export-org_1-2026-12-09.json"',
        new Date("2026-12-09T10:00:00Z"),
      ),
    ).toBe("baynun-export-org_1-2026-12-09.json");
  });

  it("falls back to a dated name, never a path", () => {
    const now = new Date("2026-12-09T10:00:00Z");
    expect(exportFilename(null, now)).toBe("baynun-export-2026-12-09.json");
    expect(exportFilename('attachment; filename="../x.json"', now)).toBe(
      "baynun-export-2026-12-09.json",
    );
  });
});
