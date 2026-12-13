import { describe, expect, it } from "vitest";
import * as z from "zod";

import { buildRuntimeArgsSchema } from "./schema-builder";

describe("buildRuntimeArgsSchema", () => {
  it("an enum lists its allowed values", () => {
    const schema = buildRuntimeArgsSchema({
      properties: {
        detail: { type: "enum", required: true, enumValues: ["a", "b"] },
      },
    });
    expect(schema.safeParse({ detail: "a" }).success).toBe(true);
    expect(schema.safeParse({ detail: "c" }).success).toBe(false);
    expect(JSON.stringify(z.toJSONSchema(schema))).toContain(
      '"enum":["a","b"]',
    );
  });

  it.each([
    ["missing", undefined],
    ["empty", []],
  ])(
    "an enum with %s values falls back to a bounded string",
    (_label, enumValues) => {
      const schema = buildRuntimeArgsSchema({
        properties: { detail: { type: "enum", required: true, enumValues } },
      });
      expect(schema.safeParse({ detail: "anything" }).success).toBe(true);
      expect(schema.safeParse({ detail: "x".repeat(2001) }).success).toBe(
        false,
      );
      const json = JSON.stringify(z.toJSONSchema(schema));
      expect(json).not.toContain('"not"');
      expect(json).toContain('"type":"string"');
    },
  );
});
