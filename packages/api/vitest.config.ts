import { defineConfig, mergeConfig } from "vitest/config";

import baseConfig from "@workspace/vitest-config/base";

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      coverage: {
        // Vitest 4 only reports files a test loads; list every source file so
        // code no test imports still counts against the floor.
        include: ["src/**/*.{ts,tsx}"],
        exclude: ["src/**/*.test.{ts,tsx}", "src/test/**"],
        // Floor below the measured level (~88% lines, ~75% branches) so a
        // drop fails `pnpm test` (and so CI) without flaking on small changes.
        thresholds: {
          lines: 80,
          statements: 80,
          functions: 80,
          branches: 70,
        },
      },
    },
    oxc: {
      jsx: {
        runtime: "automatic",
      },
    },
  }),
);
