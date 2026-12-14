import { z } from "zod";

/**
 * Zod builds object schemas with a `new Function` fast path, and probes for
 * it once with `new Function("")`. The strict CSP (no `unsafe-eval`, see
 * `security.ts`) blocks that probe; the error is caught, but Firefox still
 * logs the violation on every page (issue #769). `jitless` skips the probe.
 * It must run before any schema is built, so `instrumentation-client.ts`
 * imports this module first.
 */
z.config({ jitless: true });
