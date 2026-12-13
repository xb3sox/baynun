import { NodeEnv } from "@workspace/shared/constants";

type EnvSource = Readonly<Record<string, string | undefined>>;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Where the billing sandbox (`BILLING_PROVIDER=sandbox`) may run. Import-pure
 * (reads only `source`), so the production configuration guard and the
 * sandbox itself apply the same rule:
 *
 * - any non-production build (local dev, tests);
 * - a production build only for a local run: `ALLOW_LOCAL_PRODUCTION=true`
 *   while `URL` is a localhost URL (the E2E suite runs a production build on
 *   localhost). A real deployment has a public `URL`, so the sandbox never
 *   runs there, whatever else is set.
 */
export const isSandboxAllowed = (source: EnvSource): boolean =>
  source.NODE_ENV !== NodeEnv.PRODUCTION || isLocalProductionRun(source);

const isLocalProductionRun = (source: EnvSource): boolean => {
  if (source.ALLOW_LOCAL_PRODUCTION?.trim() !== "true") return false;
  const raw = source.URL?.trim();
  if (!raw || !URL.canParse(raw)) return false;
  const { hostname } = new URL(raw);
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith(".localhost");
};
