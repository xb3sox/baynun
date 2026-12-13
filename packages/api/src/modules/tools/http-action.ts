import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { safeHttpRequest } from "../core/safe-http";
import {
  hostMatchesAllowlist,
  validateAllowedHostsList,
} from "./schema-builder";
import { redactSecretValues, redactSecretValuesDeep } from "./secrets-vault";

import type { SafeHttpDeps } from "../core/safe-http";
import type {
  HttpActionToolConfig,
  ToolParameterSchema,
} from "@workspace/db/schema";

const ANY_PLACEHOLDER_REGEX = /\{\{([^{}]*)\}\}/g;
const IDENTIFIER_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const SECRET_REF_REGEX = /^secret:([A-Z][A-Z0-9_]{1,63})$/;
const ARG_REF_REGEX = /^arg:([a-zA-Z_][a-zA-Z0-9_]{0,63})$/;
const HEADER_NAME_REGEX = /^[a-zA-Z0-9-]+$/;
const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "te",
  "trailer",
]);

function extractTemplateUrlHost(urlTemplate: string): URL {
  const trimmed = urlTemplate.trim();
  if (!/^https:\/\//i.test(trimmed)) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_url_template",
      message: "HTTP action URL template must start with https://",
    });
  }

  const authorityMatch = /^https:\/\/([^/?#]+)/i.exec(trimmed);
  const rawAuthority = authorityMatch?.[1] ?? "";
  if (!rawAuthority || /[{}@\s]/.test(rawAuthority)) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_url_template",
      message:
        "URL template authority must be a static allowlisted hostname without variables or credentials",
    });
  }

  const dummyUrlString = trimmed.replaceAll(ANY_PLACEHOLDER_REGEX, "param");
  let parsed: URL;
  try {
    parsed = new URL(dummyUrlString);
  } catch {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_url_template",
      message: "HTTP action urlTemplate is not a valid HTTPS URL",
    });
  }

  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_url_template",
      message: "HTTP action urlTemplate must be HTTPS without credentials",
    });
  }

  return parsed;
}

/** Hostname an HTTP action targets; the URL authority is always static. */
export function httpActionTargetHost(urlTemplate: string): string {
  return extractTemplateUrlHost(urlTemplate).hostname;
}

export function extractSecretNamesFromHttpConfig(
  config: HttpActionToolConfig,
): string[] {
  const names = new Set<string>();
  for (const rawValue of Object.values(config.headers ?? {})) {
    for (const match of rawValue.matchAll(ANY_PLACEHOLDER_REGEX)) {
      const inner = match[1] ?? "";
      const secMatch = SECRET_REF_REGEX.exec(inner);
      if (secMatch?.[1]) {
        names.add(secMatch[1]);
      }
    }
  }
  return [...names];
}

function validateBodyPlaceholders(
  node: unknown,
  declaredParams: Set<string>,
  depth = 0,
): void {
  if (depth > 16) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_body_template",
      message: "Body template nesting depth exceeded",
    });
  }
  if (typeof node === "string") {
    for (const match of node.matchAll(ANY_PLACEHOLDER_REGEX)) {
      const key = match[1] ?? "";
      if (!IDENTIFIER_REGEX.test(key) || !declaredParams.has(key)) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.invalid_body_template",
          message: `Body template placeholder "{{${key}}}" does not reference a declared parameter`,
        });
      }
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      validateBodyPlaceholders(item, declaredParams, depth + 1);
    }
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const val of Object.values(node)) {
      validateBodyPlaceholders(val, declaredParams, depth + 1);
    }
  }
}

export function validateHttpActionConfig(
  config: HttpActionToolConfig,
  inputSchema: ToolParameterSchema,
): HttpActionToolConfig {
  const normalizedHosts = validateAllowedHostsList(config.allowedHosts);
  const declaredParams = new Set(Object.keys(inputSchema.properties));
  const parsedTemplateUrl = extractTemplateUrlHost(config.urlTemplate);

  if (!hostMatchesAllowlist(parsedTemplateUrl.hostname, normalizedHosts)) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "ssrf.host_not_allowlisted",
      message: `URL host "${parsedTemplateUrl.hostname}" is not in allowedHosts`,
    });
  }

  for (const match of config.urlTemplate.matchAll(ANY_PLACEHOLDER_REGEX)) {
    const key = match[1] ?? "";
    if (!IDENTIFIER_REGEX.test(key) || !declaredParams.has(key)) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.invalid_url_template",
        message: `URL placeholder "{{${key}}}" must match a declared input parameter`,
      });
    }
  }

  const normalizedHeaders: Record<string, string> | undefined = config.headers
    ? {}
    : undefined;
  if (config.headers) {
    const entries = Object.entries(config.headers);
    if (entries.length > 20) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.invalid_headers",
        message: "At most 20 static/templated headers are supported",
      });
    }
    for (const [headerName, headerVal] of entries) {
      const cleanName = headerName.trim();
      const lowerName = cleanName.toLowerCase();
      if (
        !HEADER_NAME_REGEX.test(cleanName) ||
        FORBIDDEN_HEADER_NAMES.has(lowerName)
      ) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.invalid_headers",
          message: `Header name "${headerName}" is invalid or restricted`,
        });
      }
      if (/[\r\n]/.test(headerVal)) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.invalid_headers",
          message: `Header "${headerName}" value contains invalid newline characters`,
        });
      }
      for (const match of headerVal.matchAll(ANY_PLACEHOLDER_REGEX)) {
        const token = match[1] ?? "";
        const isSecret = SECRET_REF_REGEX.test(token);
        const argMatch = ARG_REF_REGEX.exec(token);
        if (!isSecret && !(argMatch?.[1] && declaredParams.has(argMatch[1]))) {
          throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
            code: "tool.invalid_headers",
            message: `Header "${headerName}" contains invalid placeholder "{{${token}}}"`,
          });
        }
      }
      if (normalizedHeaders) {
        normalizedHeaders[cleanName] = headerVal;
      }
    }
  }

  if (config.method === "GET" && config.bodyTemplate !== undefined) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_body_template",
      message: "GET HTTP actions cannot define a request bodyTemplate",
    });
  }

  if (config.bodyTemplate !== undefined) {
    validateBodyPlaceholders(config.bodyTemplate, declaredParams);
  }

  return {
    ...config,
    urlTemplate: config.urlTemplate.trim(),
    allowedHosts: normalizedHosts,
    ...(normalizedHeaders ? { headers: normalizedHeaders } : {}),
  };
}

function stringifyPrimitiveArg(val: unknown): string {
  if (
    typeof val === "string" ||
    typeof val === "number" ||
    typeof val === "boolean"
  ) {
    return String(val);
  }
  throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code: "tool.invalid_arguments",
    message: "Template argument must be a primitive string, number, or boolean",
  });
}

function renderBodyValue(
  node: unknown,
  args: Record<string, unknown>,
  depth = 0,
): unknown {
  if (depth > 16) return node;
  if (typeof node === "string") {
    const exactMatch = /^\{\{([a-zA-Z_][a-zA-Z0-9_]{0,63})\}\}$/.exec(node);
    if (exactMatch?.[1]) {
      const val = args[exactMatch[1]];
      if (val === undefined) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.missing_argument",
          message: `Missing required template argument "${exactMatch[1]}"`,
        });
      }
      return val;
    }

    return node.replaceAll(ANY_PLACEHOLDER_REGEX, (_full, key: string) => {
      const val = args[key];
      if (val === undefined || val === null) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.missing_argument",
          message: `Missing required template argument "${key}"`,
        });
      }
      return stringifyPrimitiveArg(val);
    });
  }
  if (Array.isArray(node)) {
    return node.map((item) => renderBodyValue(item, args, depth + 1));
  }
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = renderBodyValue(v, args, depth + 1);
    }
    return out;
  }
  return node;
}

export function renderHttpActionRequest(input: {
  config: HttpActionToolConfig;
  args: Record<string, unknown>;
  secretMap: Map<string, string>;
  primarySecretValue?: string;
}): {
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH";
  headers: Record<string, string>;
  body?: string;
} {
  const templateUrl = extractTemplateUrlHost(input.config.urlTemplate);

  const renderedUrlString = input.config.urlTemplate
    .trim()
    .replaceAll(ANY_PLACEHOLDER_REGEX, (_full, key: string) => {
      const val = input.args[key];
      if (val === undefined || val === null) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.missing_argument",
          message: `Missing URL template parameter "${key}"`,
        });
      }
      const rawArg = stringifyPrimitiveArg(val);
      if (rawArg === "." || rawArg === "..") {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.invalid_arguments",
          message: "Dot path segments '.' and '..' are not permitted",
        });
      }
      return encodeURIComponent(rawArg).replaceAll(".", "%2E");
    });

  let parsedRendered: URL;
  try {
    parsedRendered = new URL(renderedUrlString);
  } catch {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_rendered_url",
      message: "Rendered HTTP action URL is malformed",
    });
  }

  const rawPathMatch = /^https:\/\/[^/?#]+([^?#]*)/i.exec(renderedUrlString);
  const rawPath = rawPathMatch?.[1] || "/";
  for (const segment of rawPath.split("/")) {
    let decodedSegment = segment;
    try {
      decodedSegment = decodeURIComponent(segment);
    } catch {
      decodedSegment = segment;
    }
    if (decodedSegment === "." || decodedSegment === "..") {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.invalid_rendered_url",
        message: "Dot path segments are not permitted in rendered URLs",
      });
    }
  }
  if (
    rawPath !== parsedRendered.pathname &&
    rawPath.split("/").length !== parsedRendered.pathname.split("/").length
  ) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_rendered_url",
      message: "URL path normalization mismatch rejected",
    });
  }

  if (
    parsedRendered.protocol !== "https:" ||
    parsedRendered.username ||
    parsedRendered.password ||
    parsedRendered.host.toLowerCase() !== templateUrl.host.toLowerCase() ||
    !hostMatchesAllowlist(parsedRendered.hostname, input.config.allowedHosts)
  ) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "ssrf.host_not_allowlisted",
      message: "Rendered request target does not match static allowlisted host",
    });
  }

  const renderedHeaders: Record<string, string> = {
    accept: "application/json",
  };
  let hasAuthorization = false;

  for (const [key, templateVal] of Object.entries(input.config.headers ?? {})) {
    const cleanKey = key.trim();
    const lowerKey = cleanKey.toLowerCase();
    if (lowerKey === "authorization") {
      hasAuthorization = true;
    }
    const renderedVal = templateVal.replaceAll(
      ANY_PLACEHOLDER_REGEX,
      (_full, token: string) => {
        const secMatch = SECRET_REF_REGEX.exec(token);
        if (secMatch?.[1]) {
          const secVal = input.secretMap.get(secMatch[1]);
          if (secVal === undefined) {
            throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
              code: "tool.missing_secret",
              message: `Referenced workspace secret "${secMatch[1]}" was not found`,
            });
          }
          return secVal;
        }
        const argMatch = ARG_REF_REGEX.exec(token);
        if (argMatch?.[1]) {
          const argVal = input.args[argMatch[1]];
          if (argVal === undefined || argVal === null) {
            throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
              code: "tool.missing_argument",
              message: `Missing header parameter "${argMatch[1]}"`,
            });
          }
          return stringifyPrimitiveArg(argVal);
        }
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "tool.invalid_headers",
          message: `Unsupported header placeholder "{{${token}}}"`,
        });
      },
    );

    if (/[\r\n\0]/.test(renderedVal)) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.invalid_headers",
        message: `Rendered header "${cleanKey}" contains forbidden control characters`,
      });
    }
    renderedHeaders[lowerKey] = renderedVal;
  }

  if (input.primarySecretValue && !hasAuthorization) {
    if (/[\r\n\0]/.test(input.primarySecretValue)) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.invalid_headers",
        message: "Primary secret contains forbidden control characters",
      });
    }
    renderedHeaders.authorization = `Bearer ${input.primarySecretValue}`;
  }

  let body: string | undefined;
  if (
    input.config.method !== "GET" &&
    input.config.bodyTemplate !== undefined
  ) {
    const renderedBodyObj = renderBodyValue(
      input.config.bodyTemplate,
      input.args,
    );
    body = JSON.stringify(renderedBodyObj);
    if (!renderedHeaders["content-type"]) {
      renderedHeaders["content-type"] = "application/json";
    }
  }

  return {
    url: parsedRendered.toString(),
    method: input.config.method,
    headers: renderedHeaders,
    body,
  };
}

export async function executeHttpActionSandboxed(
  input: {
    config: HttpActionToolConfig;
    args: Record<string, unknown>;
    secretMap: Map<string, string>;
    primarySecretValue?: string;
    secretsToRedact: string[];
  },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<{ status: number; contentType: string | null; body: unknown }> {
  const rendered = renderHttpActionRequest({
    config: input.config,
    args: input.args,
    secretMap: input.secretMap,
    primarySecretValue: input.primarySecretValue,
  });

  const timeoutMs = Math.min(
    Math.max(input.config.timeoutMs ?? 8000, 1000),
    15_000,
  );
  const maxBytes = Math.min(
    Math.max(input.config.maxResponseBytes ?? 65_536, 1024),
    262_144,
  );

  const response = await safeHttpRequest(
    {
      url: rendered.url,
      method: rendered.method,
      headers: rendered.headers,
      body: rendered.body,
      requireHttps: true,
      allowedHosts: input.config.allowedHosts,
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs,
      maxBytes,
    },
    deps.safeHttpDeps,
  );

  const rawContentType = response.headers["content-type"];
  const contentType = Array.isArray(rawContentType)
    ? (rawContentType[0] ?? null)
    : (rawContentType ?? null);

  const rawText = response.bodyBuffer.toString("utf8");
  let parsedBody: unknown = redactSecretValues(rawText, input.secretsToRedact);
  const isJsonMediaType =
    contentType !== null &&
    /\bapplication\/(?:[a-z0-9.+-]+\+)?json\b/i.test(contentType);
  if (isJsonMediaType && rawText.trim()) {
    try {
      parsedBody = redactSecretValuesDeep(
        JSON.parse(rawText),
        input.secretsToRedact,
      );
    } catch {
      parsedBody = redactSecretValues(rawText, input.secretsToRedact);
    }
  }

  return {
    status: response.status,
    contentType,
    body: parsedBody,
  };
}
