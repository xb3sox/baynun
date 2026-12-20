import { defineConfig } from "vitest/config";

export default defineConfig({
  // tsconfig keeps JSX as `preserve` for the email dev server; tests need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["src/**/*.test.ts"],
    env: { SKIP_ENV_VALIDATION: "1", CONTACT_EMAIL: "support@baynun.example" },
  },
});
