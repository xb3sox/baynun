import { defineConfig } from "vitest/config";

export default defineConfig({
  // tsconfig keeps JSX as `preserve` for Next; tests need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
