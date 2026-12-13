// Fails when server-only env config reaches the browser bundle (issue #747).
// Reads the `next build` output (.next/static), so run it after a build:
//   pnpm --filter web build && pnpm --filter web check:client-env
//
// A marker is something only server code names: a server-only variable of the
// web env schema, or a public sample secret from the production guard
// (packages/api/src/production-config.ts). Neither belongs in a client chunk.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SERVER_ONLY_MARKERS: readonly string[] = [
  // apps/web/env.config.ts server schema
  "CONTACT_EMAIL",
  "CSP_REPORT_ONLY",
  "SUPPORT_WIDGET_AGENT_ID",
  // @workspace/api env preset (not BETTER_AUTH_SECRET: better-auth's own client
  // code names it in a lazy env getter)
  "SECRETS_ENCRYPTION_KEY",
  // KNOWN_SAMPLE_SECRETS and CI_FIXTURE_SECRETS (production guard)
  "dev-secret-change-in-production-32bytes",
  "lT4GdPj3OSx00OcTRUdwywn1DNgBBuvK",
  "sk_test_placeholder",
  "whsec_placeholder",
  "ci-only-not-a-real-auth-secret-0123456789",
  "ci-only-not-a-real-vault-key-0123456789",
];

export interface Leak {
  file: string;
  marker: string;
}

export const findLeaks = (
  staticDir: string,
  markers: readonly string[] = SERVER_ONLY_MARKERS,
): Leak[] =>
  listFiles(staticDir)
    .filter((file) => /\.(?:js|mjs|css|html|json|map)$/.test(file))
    .flatMap((file) => {
      const source = readFileSync(file, "utf8");
      return markers
        .filter((marker) => source.includes(marker))
        .map((marker) => ({ file: relative(staticDir, file), marker }));
    });

const listFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const file = join(dir, name);
    return statSync(file).isDirectory() ? listFiles(file) : [file];
  });

const main = () => {
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const staticDir = join(appDir, ".next", "static");
  const leaks = findLeaks(staticDir);
  if (leaks.length > 0) {
    for (const { file, marker } of leaks) console.error(`${file}: ${marker}`);
    console.error(
      "\nServer-only env reached the client bundle. Client code reads env through env.client.ts, never env.config.ts.",
    );
    process.exit(1);
  }
  console.log(
    `ok   no server-only env in ${relative(appDir, staticDir)} (${SERVER_ONLY_MARKERS.length} markers)`,
  );
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
