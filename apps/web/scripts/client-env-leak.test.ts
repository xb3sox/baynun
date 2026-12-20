import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findLeaks, SERVER_ONLY_MARKERS } from "./client-env-leak";

let staticDir: string;

const write = (path: string, contents: string) => {
  const file = join(staticDir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
};

describe("client env leak check", () => {
  beforeEach(() => {
    staticDir = mkdtempSync(join(tmpdir(), "client-env-"));
  });

  afterEach(() => {
    rmSync(staticDir, { recursive: true, force: true });
  });

  it("passes chunks that read only public env", () => {
    write("chunks/app.js", 'const url="https://baynun.app";NEXT_PUBLIC_URL;');
    expect(findLeaks(staticDir)).toEqual([]);
  });

  it("reports every server-only marker by file", () => {
    write(
      "chunks/nested/env.js",
      'server:{CONTACT_EMAIL:z.email()};["dev-secret-change-in-production-32bytes"]',
    );
    write("chunks/other.js", "ok");
    expect(findLeaks(staticDir)).toEqual([
      { file: join("chunks", "nested", "env.js"), marker: "CONTACT_EMAIL" },
      {
        file: join("chunks", "nested", "env.js"),
        marker: "dev-secret-change-in-production-32bytes",
      },
    ]);
  });

  it("ignores binary assets", () => {
    write("media/font.woff2", "CONTACT_EMAIL");
    expect(findLeaks(staticDir)).toEqual([]);
  });

  it("guards the server schema and the sample secrets", () => {
    expect(SERVER_ONLY_MARKERS).toEqual(
      expect.arrayContaining(["CONTACT_EMAIL", "sk_test_placeholder"]),
    );
  });
});
