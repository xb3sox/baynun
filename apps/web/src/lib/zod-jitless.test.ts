import { describe, expect, it } from "vitest";
import { z } from "zod";

describe("zod-jitless", () => {
  it("turns off Zod's eval probe before any schema is built", async () => {
    await import("./zod-jitless");

    expect(z.config().jitless).toBe(true);
  });

  it("is the first import of the client instrumentation", async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(
      new URL("../../instrumentation-client.ts", import.meta.url),
      "utf8",
    );
    const firstImport = source.match(/^(?:import|export)\b.*$/m)?.[0];

    expect(firstImport).toBe('import "./src/lib/zod-jitless";');
  });
});
