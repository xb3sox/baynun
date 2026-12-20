import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    exclude: [...configDefaults.exclude, "**/e2e/**"],
    // Tests never call Have I Been Pwned (#913), whatever NODE_ENV the shell sets.
    env: { AUTH_BREACHED_PASSWORD_CHECK: "false" },
    coverage: {
      enabled: true,
      provider: "v8",
      reporter: [
        [
          "json",
          {
            file: `../coverage.json`,
          },
        ],
      ],
    },
  },
});
