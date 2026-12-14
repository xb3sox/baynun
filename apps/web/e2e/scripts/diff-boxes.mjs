// Prints where each failed visual capture differs from its baseline (#357):
// the bounding box of the changed pixels, so a CI log shows the unstable
// region without downloading the images. Usage: node diff-boxes.mjs <dir>
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { PNG } = require(
  require.resolve("playwright-core/lib/utilsBundle", {
    paths: [require.resolve("@playwright/test")],
  }),
);

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : [join(dir, entry.name)],
  );

for (const actual of files(process.argv[2] ?? "e2e/test-results")) {
  if (!actual.endsWith("-actual.png")) continue;
  const expectedPath = actual.replace(/-actual\.png$/, "-expected.png");
  let expected;
  try {
    expected = PNG.sync.read(readFileSync(expectedPath));
  } catch {
    continue;
  }
  const received = PNG.sync.read(readFileSync(actual));
  const name = actual.split("/").pop();
  if (
    expected.width !== received.width ||
    expected.height !== received.height
  ) {
    console.log(
      `${name}: size ${expected.width}x${expected.height} -> ${received.width}x${received.height}`,
    );
    continue;
  }
  let [top, left, bottom, right, count] = [Infinity, Infinity, -1, -1, 0];
  for (let y = 0; y < received.height; y++) {
    for (let x = 0; x < received.width; x++) {
      const i = (y * received.width + x) * 4;
      if (
        expected.data[i] !== received.data[i] ||
        expected.data[i + 1] !== received.data[i + 1] ||
        expected.data[i + 2] !== received.data[i + 2]
      ) {
        count++;
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
  }
  console.log(
    count
      ? `${name}: ${count} px in x ${left}-${right}, y ${top}-${bottom} (page ${received.width}x${received.height})`
      : `${name}: identical`,
  );
}
