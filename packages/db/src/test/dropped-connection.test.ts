import { connect, createServer } from "node:net";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { env } from "../env";

import type { AddressInfo, Socket } from "node:net";

const upstream = new URL(env.DATABASE_URL);
const lines = new Set<Socket>();

/** Passes bytes to the real database until `drop` cuts every line. */
const relay = createServer((client) => {
  const server = connect(Number(upstream.port || 5432), upstream.hostname);
  client.pipe(server);
  server.pipe(client);
  lines.add(client);
  for (const socket of [client, server]) {
    socket.on("error", () => undefined);
    socket.on("close", () => {
      client.destroy();
      server.destroy();
    });
  }
});

/** `reset` ends the line with an error (RST), otherwise it just closes. */
const drop = (reset = false) => {
  lines.forEach((line) => (reset ? line.resetAndDestroy() : line.destroy()));
  lines.clear();
};

beforeAll(
  () =>
    new Promise<void>((resolve) => {
      relay.listen(0, "127.0.0.1", resolve);
    }),
);

afterAll(() => {
  drop();
  relay.close();
});

/**
 * postgres.js 3.4.9 queues the ROLLBACK on a socket that is already gone. That
 * either ended the process (a write from a timer nobody can catch) or left the
 * pool slot waiting forever (#1045). `patches/postgres@3.4.9.patch` fixes both.
 */
describe("a connection dropped inside a transaction", () => {
  it.each([
    { how: "closed", reset: false, max: 1 },
    { how: "closed", reset: false, max: 5 },
    { how: "reset", reset: true, max: 1 },
    { how: "reset", reset: true, max: 5 },
  ])(
    "rejects and keeps all $max slots usable ($how)",
    async ({ reset, max }) => {
      const url = new URL(upstream);
      url.hostname = "127.0.0.1";
      url.port = String((relay.address() as AddressInfo).port);
      const client = postgres(url.toString(), {
        max,
        prepare: false,
        backoff: () => 0,
      });
      const uncaught: unknown[] = [];
      const record = (error: unknown) => uncaught.push(error);
      process.on("uncaughtExceptionMonitor", record);

      try {
        const interrupted = Array.from({ length: max }, () =>
          client.begin(async (tx) => {
            await tx`SELECT pg_sleep(5)`.catch(() => undefined);
            await tx`SELECT 1`;
          }),
        );
        setTimeout(() => drop(reset), 300);
        const outcomes = await Promise.allSettled(interrupted);
        expect(outcomes.map((outcome) => outcome.status)).toEqual(
          outcomes.map(() => "rejected"),
        );

        // More rounds than slots: a stuck slot would hang, a stale one would
        // answer with another query's row.
        for (let round = 0; round < 4; round += 1) {
          const wanted = Array.from({ length: max * 3 }, (_, index) => index);
          const rows = await Promise.all(
            wanted.map((value) => client`SELECT ${value}::int AS value`),
          );
          expect(rows.map(([row]) => row?.value as unknown)).toEqual(wanted);
        }
        expect(uncaught).toEqual([]);
      } finally {
        process.off("uncaughtExceptionMonitor", record);
        await client.end({ timeout: 1 });
      }
    },
  );
});
