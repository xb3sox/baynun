import { describe, expect, it } from "vitest";

import { httpActionTargetHost, validateHttpActionConfig } from "./http-action";

import type { HttpActionToolConfig } from "@workspace/db/schema";

const inputSchema = {
  properties: { id: { type: "string" as const, required: true } },
};

const config = (
  urlTemplate: string,
  allowedHosts = ["api.example.com"],
): HttpActionToolConfig => ({
  kind: "http_action",
  method: "GET",
  urlTemplate,
  allowedHosts,
});

// The web builder's `validateActionDraft` mirrors these cases (#411).
describe("validateHttpActionConfig: explicit ports", () => {
  it("allows an explicit port: allowedHosts match the hostname only", () => {
    const url = "https://api.example.com:8443/orders/{{id}}";
    expect(validateHttpActionConfig(config(url), inputSchema).urlTemplate).toBe(
      url,
    );
    expect(httpActionTargetHost(url)).toBe("api.example.com");
  });

  it("still rejects a host outside allowedHosts when it has a port", () => {
    expect(() =>
      validateHttpActionConfig(
        config("https://evil.example.net:8443/{{id}}"),
        inputSchema,
      ),
    ).toThrow(/not in allowedHosts/);
  });

  it.each([
    "https://api.example.com:{{id}}/orders",
    "https://api.example.com:99999/orders/{{id}}",
  ])("rejects a variable or invalid port: %s", (url) => {
    expect(() => validateHttpActionConfig(config(url), inputSchema)).toThrow(
      /HTTPS URL|static allowlisted hostname/,
    );
  });
});
