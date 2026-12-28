import { connect, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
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

const SHUTDOWN_FIELDS = Buffer.from(
  "SFATAL\0VFATAL\0C57P01\0Mterminating connection\0\0",
);
/** The error Postgres sends to every connection when it restarts. */
const SHUTDOWN_MESSAGE = Buffer.concat([
  Buffer.from([0x45, 0, 0, 0, SHUTDOWN_FIELDS.length + 4]),
  SHUTDOWN_FIELDS,
]);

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
 * pool slot waiting forever (#1045). A callback still running could also query the
 * slot's next connection (#1181). `patches/postgres@3.4.9.patch` fixes these.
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

  it("rejects a query sent after the connection closed and was reused (#1181)", async () => {
    const url = new URL(upstream);
    url.hostname = "127.0.0.1";
    url.port = String((relay.address() as AddressInfo).port);
    const client = postgres(url.toString(), {
      max: 1,
      prepare: false,
      backoff: () => 0,
    });
    const table = `late_${process.pid}_${Date.now()}`;

    try {
      await client.unsafe(`CREATE TABLE ${table} (value int)`);
      let late: Promise<unknown> = Promise.resolve();
      const interrupted = client.begin(async (tx) => {
        await tx`SELECT 1`;
        setTimeout(() => drop(), 50);
        await sleep(500);
        late = tx.unsafe(`INSERT INTO ${table} VALUES (1)`);
        await late;
      });
      await expect(interrupted).rejects.toMatchObject({
        code: "CONNECTION_CLOSED",
      });

      // Other work takes over the slot while the old callback still runs.
      await client`SELECT 1`;
      const other = client`SELECT pg_sleep(1), 2 AS value`;
      expect((await other)[0]?.value).toBe(2);

      await expect(late).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });
      expect(await client.unsafe(`SELECT * FROM ${table}`)).toEqual([]);
    } finally {
      await client.unsafe(`DROP TABLE IF EXISTS ${table}`);
      await client.end({ timeout: 1 });
    }
  });

  it.each([
    { step: 3, how: "reset" },
    { step: 4, how: "reset" },
    { step: 5, how: "reset" },
    { step: 4, how: "database shutdown" },
  ])(
    "fails only the waiting query when connecting is cut off ($how at step $step, #1181)",
    async ({ step, how }) => {
      const unhandled: unknown[] = [];
      const record = (error: unknown) => unhandled.push(error);
      process.on("unhandledRejection", record);
      let steps = 0;
      const flaky = createServer((socket) => {
        const server = connect(
          Number(upstream.port || 5432),
          upstream.hostname,
        );
        socket.pipe(server);
        for (const end of [socket, server]) {
          end.on("error", () => undefined);
          end.on("close", () => {
            socket.destroy();
            server.destroy();
          });
        }
        server.on("data", (data) => {
          steps += 1;
          if (steps !== step) socket.write(data);
          else if (how === "reset") socket.resetAndDestroy();
          else socket.end(SHUTDOWN_MESSAGE);
        });
      });
      await new Promise<void>((resolve) => {
        flaky.listen(0, "127.0.0.1", resolve);
      });
      const url = new URL(upstream);
      url.hostname = "127.0.0.1";
      url.port = String((flaky.address() as AddressInfo).port);
      const client = postgres(url.toString(), {
        max: 1,
        prepare: false,
        backoff: () => 0,
      });

      try {
        const results = [];
        for (let round = 0; round < 4; round += 1) {
          results.push(
            await client`SELECT 1 AS ok`.then(
              () => "ok",
              () => "failed",
            ),
          );
        }
        expect(results.filter((result) => result === "failed").length).toBe(1);
        expect(results.at(-1)).toBe("ok");
        await sleep(20);
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", record);
        await client.end({ timeout: 1 });
        flaky.close();
      }
    },
  );
});
