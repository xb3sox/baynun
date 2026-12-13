import { describe, expect, it } from "vitest";

import { ApiError } from "../../lib/api-error";
import {
  canEditSecretHosts,
  normalizeSecretHost,
  parseSecretHosts,
  secretHostDenial,
} from "./secret-hosts";

describe("normalizeSecretHost", () => {
  it("accepts hostnames and subdomain wildcards, lowercased", () => {
    expect(normalizeSecretHost(" API.Example.com ")).toBe("api.example.com");
    expect(normalizeSecretHost("*.example.com")).toBe("*.example.com");
    expect(normalizeSecretHost("*.api.example.co")).toBe("*.api.example.co");
  });

  it("rejects hosts the API blocks: non-public, IP and single-label", () => {
    for (const bad of [
      "localhost",
      "*.localhost",
      "app.localhost",
      "crm",
      "*.crm",
      "10.0.0.1",
      "*.10.0.0.1",
      "::1",
      "printer.local",
      "*.local",
      "*.corp.local",
      "db.internal",
      "*.internal",
      "example.123",
      "*.*.example.com",
    ]) {
      expect(normalizeSecretHost(bad)).toBeNull();
    }
  });

  it("rejects URLs, ports, paths and bare wildcards", () => {
    for (const bad of [
      "",
      "https://api.example.com",
      "api.example.com:443",
      "api.example.com/v1",
      "user@example.com",
      "*",
      "*.",
      "example.com.",
      "a b.com",
    ]) {
      expect(normalizeSecretHost(bad)).toBeNull();
    }
  });
});

describe("parseSecretHosts", () => {
  it("splits on commas and whitespace and drops duplicates", () => {
    expect(
      parseSecretHosts("a.example.com, B.example.com  a.example.com"),
    ).toEqual({ hosts: ["a.example.com", "b.example.com"], invalid: [] });
  });

  it("reports invalid entries", () => {
    expect(parseSecretHosts("ok.example.com, https://bad.example")).toEqual({
      hosts: ["ok.example.com"],
      invalid: ["https://bad.example"],
    });
  });

  it("treats an empty field as no hosts", () => {
    expect(parseSecretHosts("  ")).toEqual({ hosts: [], invalid: [] });
  });
});

describe("secretHostDenial", () => {
  it("reads the secret and host from tool.secret_host_not_allowed", () => {
    const error = new ApiError(
      403,
      "tool.secret_host_not_allowed",
      'Secret "CRM_API_KEY" is not allowed for host "api.crm.example"; a workspace owner must add this host to the secret',
    );
    expect(secretHostDenial(error)).toEqual({
      secret: "CRM_API_KEY",
      host: "api.crm.example",
    });
  });

  it("still flags the code when the message has no names", () => {
    const error = new ApiError(403, "tool.secret_host_not_allowed", "");
    expect(secretHostDenial(error)).toEqual({ secret: "", host: "" });
  });

  it("ignores other errors", () => {
    expect(
      secretHostDenial(new ApiError(403, "error.forbidden", "nope")),
    ).toBeNull();
    expect(secretHostDenial(new Error("boom"))).toBeNull();
  });
});

describe("canEditSecretHosts", () => {
  it("is false for integration-managed secrets", () => {
    expect(canEditSecretHosts("integration:shopify")).toBe(false);
    expect(canEditSecretHosts("CRM_API_KEY")).toBe(true);
  });
});
