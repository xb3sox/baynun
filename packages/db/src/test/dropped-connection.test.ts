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

const drop = () => {
  lines.forEach((line) => line.destroy());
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
 * postgres.js 3.4.9 writes the ROLLBACK to a socket that is already gone, from
 * a timer nobody can catch, so one dropped connection ended the whole process
 * (#1045). `patches/postgres@3.4.9.patch` skips that write.
 */
describe("a connection dropped inside a transaction", () => {
  it("rejects the transaction and leaves the pool usable", async () => {
    const url = new URL(upstream);
    url.hostname = "127.0.0.1";
    url.port = String((relay.address() as AddressInfo).port);
    const client = postgres(url.toString(), { max: 1, prepare: false });
    const uncaught: unknown[] = [];
    const record = (error: unknown) => uncaught.push(error);
    process.on("uncaughtExceptionMonitor", record);

    try {
      const interrupted = client.begin(async (tx) => {
        setTimeout(drop, 100);
        await tx`SELECT pg_sleep(5)`;
      });
      await expect(interrupted).rejects.toMatchObject({
        code: "CONNECTION_CLOSED",
      });
      expect(await client`SELECT 1 AS ok`).toEqual([{ ok: 1 }]);
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtExceptionMonitor", record);
      await client.end({ timeout: 1 });
    }
  });
});
