import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { check, findLinks } from "./doc-links.mjs";

await test("finds relative inline, image and reference links", () => {
  const text = [
    'See [a](./a.md#part) and ![img](img/x.webp "title").',
    "[ref]: ../b.md",
    "[web](https://example.com) [mail](mailto:x@y.z) [anchor](#top)",
  ].join("\n");
  assert.deepEqual(findLinks(text).sort(), ["../b.md", "./a.md", "img/x.webp"]);
});

await test("ignores links inside code", () => {
  const text = "```md\n[x](missing.md)\n```\nInline `[y](missing.md)` too.";
  assert.deepEqual(findLinks(text), []);
});

await test("reports only targets that do not exist", () => {
  const root = mkdtempSync(join(tmpdir(), "doc-links-"));
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs/here.md"), "x");
  writeFileSync(
    join(root, "docs/index.md"),
    "[ok](./here.md) [root](/docs/here.md) [gone](./gone.md)",
  );
  assert.deepEqual(check(["docs/index.md"], root), [
    "docs/index.md: ./gone.md",
  ]);
});
