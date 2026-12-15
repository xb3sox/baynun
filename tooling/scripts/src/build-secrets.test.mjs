import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Every secret the web image build requires must be supplied by each workflow
// that builds it; .dockerignore drops .env files, so a missing one fails the build.
const root = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

const requiredSecrets = [
  ...read("apps/web/Dockerfile").matchAll(
    /--mount=type=secret,id=(\w+),[^\s]*required=true/g,
  ),
].map(([, id]) => id);

const workflows = [
  ".github/workflows/deploy-staging.yml",
  ".github/workflows/deploy-production.yml",
  ".github/workflows/docker-images.yml",
];

await test("the web Dockerfile requires build secrets", () => {
  assert.ok(requiredSecrets.includes("DATABASE_URL"));
});

for (const workflow of workflows) {
  await test(`${workflow} supplies every required web build secret`, () => {
    const text = read(workflow);
    const missing = requiredSecrets.filter(
      (id) => !new RegExp(`^\\s+${id}=\\$\\{\\{`, "m").test(text),
    );
    assert.deepEqual(missing, []);
  });
}
