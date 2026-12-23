import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";

it("renders handoff notices with the worker's start command JSX runtime", () => {
  // Vitest and the production bundle both transform JSX automatically. Run
  // with tsx as in worker start, so a missing JSX transform fails here too.
  const result = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      `
        import { getTemplate } from "../../packages/email/src/templates/index.ts";
        for (const locale of ["ar", "en"]) {
          const {html, text} = await getTemplate({
            id: "handoff-waiting",
            locale,
            variables: {url: "https://app.baynun.example/inbox", agent: "Demo Guide"},
          });
          const dir = locale === "ar" ? "rtl" : "ltr";
          if (html.includes('dir="' + dir + '"') && text.includes("Demo Guide")) {
            console.log(locale);
          }
        }
      `,
    ],
    {
      cwd: path.join(import.meta.dirname, "../.."),
      env: {
        ...process.env,
        SKIP_ENV_VALIDATION: "1",
        CONTACT_EMAIL: "support@baynun.example",
      },
      encoding: "utf8",
      timeout: 20_000,
    },
  );
  expect(result.trim().split(/\s+/)).toEqual(["ar", "en"]);
}, 25_000);
