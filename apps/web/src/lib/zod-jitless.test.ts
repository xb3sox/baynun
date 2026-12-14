import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

describe("zod-jitless", () => {
  it("turns off Zod's eval probe before any schema is built", async () => {
    await import("./zod-jitless");

    expect(z.config().jitless).toBe(true);
  });

  it("does not import zod (it would join every page's root bundle)", async () => {
    expect(await read("./zod-jitless.ts")).not.toMatch(/from ["']zod/);
  });

  it("is the first import of the client instrumentation", async () => {
    const source = await read("../../instrumentation-client.ts");
    const firstImport = source.match(/^(?:import|export)\b.*$/m)?.[0];

    expect(firstImport).toBe('import "./src/lib/zod-jitless";');
  });
});
