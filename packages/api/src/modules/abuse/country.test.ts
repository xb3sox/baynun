import { afterEach, describe, expect, it, vi } from "vitest";

import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import {
  agentCountryAccessSchema,
  assertCountryAllowed,
  COUNTRY_BLOCKED_CODE,
  decideCountryAccess,
  extractClientCountry,
  resetCountryLogForTest,
} from "./country";

import type { AgentCountryAccess } from "@workspace/db/schema";

const headersOf = (values: Record<string, string>) => new Headers(values);

const BOTH = { "cf-ipcountry": "SA", "x-vercel-ip-country": "EG" };

afterEach(() => {
  vi.restoreAllMocks();
  resetCountryLogForTest();
});

describe("extractClientCountry", () => {
  it("cloudflare: reads cf-ipcountry only", () => {
    expect(
      extractClientCountry(headersOf(BOTH), { provider: "cloudflare" }),
    ).toBe("SA");
    expect(
      extractClientCountry(headersOf({ "x-vercel-ip-country": "EG" }), {
        provider: "cloudflare",
      }),
    ).toBeNull();
  });

  it("vercel: reads x-vercel-ip-country only", () => {
    expect(extractClientCountry(headersOf(BOTH), { provider: "vercel" })).toBe(
      "EG",
    );
    expect(
      extractClientCountry(headersOf({ "cf-ipcountry": "SA" }), {
        provider: "vercel",
      }),
    ).toBeNull();
  });

  it.each(["none", "forwarded"] as const)(
    "%s: never trusts a country header",
    (provider) => {
      expect(extractClientCountry(headersOf(BOTH), { provider })).toBeNull();
    },
  );

  it("normalises case and whitespace", () => {
    expect(
      extractClientCountry(headersOf({ "cf-ipcountry": " ae " }), {
        provider: "cloudflare",
      }),
    ).toBe("AE");
  });

  it.each(["", "XX", "SAU", "S", "1A", "SA,AE", "SÄ"])(
    "treats %j as unknown",
    (value) => {
      expect(
        extractClientCountry(headersOf({ "cf-ipcountry": value }), {
          provider: "cloudflare",
        }),
      ).toBeNull();
    },
  );

  it("keeps Cloudflare's Tor marker, which is never an owner's country", () => {
    expect(
      extractClientCountry(headersOf({ "cf-ipcountry": "T1" }), {
        provider: "cloudflare",
      }),
    ).toBe("T1");
  });
});

describe("decideCountryAccess", () => {
  const allowSa: AgentCountryAccess = { mode: "allow", countries: ["SA"] };
  const blockSa: AgentCountryAccess = { mode: "block", countries: ["SA"] };

  it("no rule, or off, allows everyone", () => {
    expect(decideCountryAccess(null, "SA")).toBe("allowed");
    expect(decideCountryAccess(undefined, null)).toBe("allowed");
    expect(decideCountryAccess({ mode: "off", countries: ["SA"] }, "SA")).toBe(
      "allowed",
    );
  });

  it("allow list: listed countries only", () => {
    expect(decideCountryAccess(allowSa, "SA")).toBe("allowed");
    expect(decideCountryAccess(allowSa, "EG")).toBe("blocked");
    expect(decideCountryAccess(allowSa, "T1")).toBe("blocked");
  });

  it("block list: everyone but listed countries", () => {
    expect(decideCountryAccess(blockSa, "SA")).toBe("blocked");
    expect(decideCountryAccess(blockSa, "EG")).toBe("allowed");
  });

  it("unknown country under a rule is reported as unknown", () => {
    expect(decideCountryAccess(allowSa, null)).toBe("unknown");
    expect(decideCountryAccess(blockSa, null)).toBe("unknown");
  });

  it("an empty list is no rule", () => {
    expect(decideCountryAccess({ mode: "allow", countries: [] }, "EG")).toBe(
      "allowed",
    );
  });
});

describe("assertCountryAllowed", () => {
  const target = { workspaceId: "ws_1", agentId: "agent_1" };

  it("refuses a blocked country with a 403 and a stable code", () => {
    let caught: unknown;
    try {
      assertCountryAllowed({
        ...target,
        access: { mode: "block", countries: ["SA"] },
        headers: headersOf({ "cf-ipcountry": "SA" }),
        provider: "cloudflare",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect(caught).toMatchObject({ status: 403, code: COUNTRY_BLOCKED_CODE });
  });

  it("lets an allowed country through without logging", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    expect(() =>
      assertCountryAllowed({
        ...target,
        access: { mode: "allow", countries: ["SA"] },
        headers: headersOf({ "cf-ipcountry": "SA" }),
        provider: "cloudflare",
      }),
    ).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it("lets an unknown country through and logs it once a minute per agent", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const call = (nowMs: number) =>
      assertCountryAllowed({
        ...target,
        access: { mode: "allow", countries: ["SA"] },
        headers: headersOf({ "cf-ipcountry": "SA" }),
        provider: "none",
        nowMs,
      });
    expect(() => call(0)).not.toThrow();
    expect(() => call(1_000)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      agentId: "agent_1",
      workspaceId: "ws_1",
      provider: "none",
    });
    call(61_000);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("does not read headers when the agent has no rule", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    assertCountryAllowed({
      ...target,
      access: null,
      headers: headersOf({}),
      provider: "none",
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("agentCountryAccessSchema", () => {
  it("upper-cases, trims and de-duplicates codes", () => {
    expect(
      agentCountryAccessSchema.parse({
        mode: "block",
        countries: [" sa", "SA", "ae"],
      }),
    ).toEqual({ mode: "block", countries: ["SA", "AE"] });
  });

  it("rejects codes that are not two letters", () => {
    for (const bad of ["SAU", "S", "1A", ""]) {
      expect(
        agentCountryAccessSchema.safeParse({ mode: "block", countries: [bad] })
          .success,
      ).toBe(false);
    }
  });

  it("needs a country unless the rule is off", () => {
    expect(
      agentCountryAccessSchema.safeParse({ mode: "allow", countries: [] })
        .success,
    ).toBe(false);
    expect(
      agentCountryAccessSchema.safeParse({ mode: "off", countries: [] })
        .success,
    ).toBe(true);
  });
});
