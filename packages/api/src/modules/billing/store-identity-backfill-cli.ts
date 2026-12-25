import { parseArgs } from "node:util";

import { createDatabase } from "@workspace/db/server";

import {
  backfillStoreIdentities,
  isVaultKeyMismatch,
} from "./store-identity-backfill";

/**
 * One-off backfill of `store_identity` for stores connected before #690
 * (issue #693). Idempotent: run it again at any time. Inserts identities,
 * and writes one on a founding seat that has none (#1033); no trial, price
 * or other billing state changes. Prints counts, never ids.
 * Run with the production env: the same BETTER_AUTH_SECRET (identity HMAC)
 * and SECRETS_ENCRYPTION_KEY (stored tokens) as the app. Exits 1 when no
 * stored token decrypts (a wrong vault key).
 *
 *   billing:backfill-store-identities [--workspace <id> ...]
 */

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { workspace: { type: "string", multiple: true } },
  });
  const executor = createDatabase(undefined, { max: 1 });
  try {
    const result = await backfillStoreIdentities({
      executor,
      ...(values.workspace ? { workspaceIds: values.workspace } : {}),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (isVaultKeyMismatch(result)) {
      process.stderr.write(
        "No stored WhatsApp token decrypts: check SECRETS_ENCRYPTION_KEY.\n",
      );
      return 1;
    }
    return 0;
  } finally {
    await executor.$client.end({ timeout: 5 });
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
