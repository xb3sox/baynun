import { isIP } from "node:net";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { matchesHostPattern } from "../core/safe-http";

import type { ToolParameterSchema } from "@workspace/db/schema";

const FQDN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PARAM_KEY_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const DEFAULT_MAX_STRING_LEN = 2000;

export const toolParameterPropertyZod = z
  .object({
    type: z.enum(["string", "number", "boolean", "enum"]),
    required: z.boolean().optional(),
    description: z.string().trim().max(300).optional(),
    minLength: z.number().int().min(0).max(4000).optional(),
    maxLength: z.number().int().min(1).max(4000).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    enumValues: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
  })
  .superRefine((prop, ctx) => {
    if (
      prop.type === "enum" &&
      (!prop.enumValues || prop.enumValues.length === 0)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Enum property requires at least one entry in enumValues",
      });
    }
    if (
      prop.minLength !== undefined &&
      prop.maxLength !== undefined &&
      prop.minLength > prop.maxLength
    ) {
      ctx.addIssue({
        code: "custom",
        message: "minLength cannot exceed maxLength",
      });
    }
    if (
      prop.min !== undefined &&
      prop.max !== undefined &&
      prop.min > prop.max
    ) {
      ctx.addIssue({
        code: "custom",
        message: "min cannot exceed max",
      });
    }
  });

export const toolParameterSchemaZod = z.object({
  properties: z
    .record(
      z
        .string()
        .regex(
          PARAM_KEY_REGEX,
          "Parameter keys must match ^[a-zA-Z_][a-zA-Z0-9_]{0,63}$",
        ),
      toolParameterPropertyZod,
    )
    .refine(
      (obj) => Object.keys(obj).length <= 20,
      "A tool may define at most 20 parameters",
    ),
});

export function buildRuntimeArgsSchema(schema: ToolParameterSchema) {
  const shape: Record<string, z.ZodType> = {};

  for (const [key, prop] of Object.entries(schema.properties)) {
    let fieldSchema: z.ZodType;

    if (prop.type === "string") {
      let str = z.string();
      if (prop.minLength !== undefined) {
        str = str.min(prop.minLength);
      }
      str = str.max(prop.maxLength ?? DEFAULT_MAX_STRING_LEN);
      fieldSchema = str;
    } else if (prop.type === "number") {
      let num = z.number().finite();
      if (prop.min !== undefined) {
        num = num.min(prop.min);
      }
      if (prop.max !== undefined) {
        num = num.max(prop.max);
      }
      fieldSchema = num;
    } else if (prop.type === "boolean") {
      fieldSchema = z.boolean();
    } else if (prop.enumValues && prop.enumValues.length > 0) {
      // A real enum, so the model's JSON Schema lists the allowed values.
      const allowedValues = prop.enumValues;
      fieldSchema = z.enum(allowedValues, {
        error: `Value must be one of: ${allowedValues.join(", ")}`,
      });
    } else {
      // A stored enum with no values (writes require one): a bounded string,
      // never `z.enum([])`, whose `{ not: {} }` schema providers may reject.
      fieldSchema = z.string().max(DEFAULT_MAX_STRING_LEN);
    }

    // The description reaches the model's JSON Schema (chat tools, #364).
    if (prop.description) {
      fieldSchema = fieldSchema.describe(prop.description);
    }
    shape[key] = prop.required ? fieldSchema : fieldSchema.optional();
  }

  return z.object(shape).strict();
}

export function validateAllowedHostsList(hosts: string[]): string[] {
  if (hosts.length === 0 || hosts.length > 20) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_allowed_hosts",
      message: "allowedHosts must contain between 1 and 20 host patterns",
    });
  }

  const normalizedList: string[] = [];
  const seen = new Set<string>();

  for (const rawEntry of hosts) {
    const entry = rawEntry.trim().toLowerCase();
    if (
      !entry ||
      entry.includes("://") ||
      entry.includes("/") ||
      entry.includes("?") ||
      entry.includes("#") ||
      entry.includes(":") ||
      entry.includes("@") ||
      /\s/.test(entry) ||
      entry.endsWith(".")
    ) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.invalid_allowed_hosts",
        message: `Invalid allowed host pattern "${rawEntry}": must be a hostname or subdomain wildcard without scheme, port, path, or credentials`,
      });
    }

    if (entry === "*" || entry === "*.") {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.invalid_allowed_hosts",
        message: "Bare wildcard allowlist entries are not permitted",
      });
    }

    if (entry.startsWith("*.")) {
      const suffix = entry.slice(2);
      if (
        suffix.includes("*") ||
        isIP(suffix) !== 0 ||
        suffix === "localhost" ||
        suffix.endsWith(".localhost") ||
        suffix.endsWith(".local") ||
        suffix.endsWith(".internal") ||
        !FQDN_PATTERN.test(suffix)
      ) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.invalid_allowed_hosts",
          message: `Wildcard pattern "${rawEntry}" must scope to a valid public domain with at least two labels`,
        });
      }
    } else {
      if (
        entry.includes("*") ||
        isIP(entry) !== 0 ||
        entry === "localhost" ||
        entry.endsWith(".localhost") ||
        entry.endsWith(".local") ||
        entry.endsWith(".internal") ||
        !FQDN_PATTERN.test(entry)
      ) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.invalid_allowed_hosts",
          message: `Allowed host "${rawEntry}" must be a public FQDN (IP addresses, localhost, and internal domains are blocked)`,
        });
      }
    }

    if (!seen.has(entry)) {
      seen.add(entry);
      normalizedList.push(entry);
    }
  }

  return normalizedList;
}

export function hostMatchesAllowlist(
  hostname: string,
  allowedHosts: string[],
): boolean {
  const normalizedHost = hostname.trim().replace(/\.+$/, "").toLowerCase();
  return allowedHosts.some((pattern) =>
    matchesHostPattern(normalizedHost, pattern),
  );
}
