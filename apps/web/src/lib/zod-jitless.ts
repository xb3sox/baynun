/**
 * Zod builds object schemas with a `new Function` fast path, and probes for
 * it once with `new Function("")`. The strict CSP (no `unsafe-eval`, see
 * `security.ts`) blocks that probe; the error is caught, but Firefox still
 * logs the violation on every page (issue #769). `jitless` skips the probe.
 *
 * It must be set before any schema is built, so `instrumentation-client.ts`
 * imports this module first. It writes Zod's shared config object
 * (`globalThis.__zod_globalConfig`, which Zod adopts when it loads) instead
 * of importing `zod`, which would put Zod in every page's root bundle.
 */
const zodGlobal = globalThis as { __zod_globalConfig?: { jitless?: boolean } };

zodGlobal.__zod_globalConfig ??= {};
zodGlobal.__zod_globalConfig.jitless = true;
