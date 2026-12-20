import { SpanStatusCode, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BasicTracerProvider,
  BatchSpanProcessor,
} from "@opentelemetry/sdk-trace-base";

import { env } from "../env";

import type { Attributes, Tracer } from "@opentelemetry/api";
import type { SpanProcessor } from "@opentelemetry/sdk-trace-base";

let initializedProvider: BasicTracerProvider | null = null;
let serviceName = "baynun-api";

/**
 * Sets the OTEL `service.name` for this process (the worker passes
 * `baynun-worker`). Call before the first span; later calls are ignored.
 */
export function setOtelServiceName(name: string): void {
  if (initializedProvider) return;
  serviceName = name;
}

function parseOtlpHeaders(raw?: string): Record<string, string> | undefined {
  if (!raw) return undefined;
  const headers: Record<string, string> = {};
  for (const part of raw.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key && val) headers[key] = val;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function normalizeOtlpTracesUrl(raw: string): string {
  const url = new URL(raw);
  if (
    url.pathname === "" ||
    url.pathname === "/" ||
    !url.pathname.endsWith("/v1/traces")
  ) {
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1/traces`;
  }
  return url.toString();
}

export function getOtelTracer(): Tracer {
  if (!initializedProvider) {
    const spanProcessors: SpanProcessor[] = [];
    if (env.OTEL_EXPORTER_OTLP_ENDPOINT) {
      const exporter = new OTLPTraceExporter({
        url: normalizeOtlpTracesUrl(env.OTEL_EXPORTER_OTLP_ENDPOINT),
        headers: parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
      });
      spanProcessors.push(new BatchSpanProcessor(exporter));
    }

    initializedProvider = new BasicTracerProvider({
      resource: resourceFromAttributes({
        "service.name": serviceName,
      }),
      spanProcessors,
    });
    trace.setGlobalTracerProvider(initializedProvider);
  }

  return initializedProvider.getTracer(serviceName);
}

export function emitOtelSpan(input: {
  name: string;
  attributes: Attributes;
  durationMs: number;
  errorMessage?: string;
}): void {
  try {
    const tracer = getOtelTracer();
    const endTime = Date.now();
    const startTime = Math.max(0, endTime - Math.max(0, input.durationMs));
    const span = tracer.startSpan(input.name, {
      startTime,
      attributes: input.attributes,
    });

    if (input.errorMessage) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: input.errorMessage,
      });
    } else {
      span.setStatus({ code: SpanStatusCode.OK });
    }

    span.end(endTime);
  } catch {
    // Telemetry errors must never disrupt request handling or streaming.
  }
}
