import { afterEach, describe, expect, it, vi } from "vitest";

import { logger } from "@workspace/shared/logger";

import { appRouter } from "../index";

/** The request-log lines one call to the real app writes. */
async function linesFor(path: string): Promise<string[]> {
  const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);
  await appRouter.request(path);
  return info.mock.calls
    .map(([line]) => line)
    .filter((line) => /^(<--|-->) /.test(line));
}

describe("request log", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    "/api/auth/magic-link/verify?token=private-value&callbackURL=%2Fdashboard",
    "/api/auth/verify-email?token=private-value",
    "/api/auth/reset-password/private-value?callbackURL=%2Fauth",
    "/api/integrations/notion/callback?code=private-value&state=private-value",
    "/api/channels/meta/oauth/callback?state=abc&code=private-value",
    "/api/channels/meta/oauth/callback?error=private-value",
    "/api/channels/email/mailbox/oauth/callback?state=abc&code=private-value",
    "/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=private-value",
    "/api/demo/private-value",
    "/api/auth/magic-link/verify%3Ftoken=private-value",
    "/api/auth/Reset%2Dpassword/private-value",
    "/api/ready?private-value",
  ])("logs %s without its private part", async (path) => {
    const lines = await linesFor(path);

    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).not.toContain("private-value");
    // The route itself stays readable.
    expect(lines[0]).toContain(path.split(/private-value|\?|%3F/)[0]);
  });
});
