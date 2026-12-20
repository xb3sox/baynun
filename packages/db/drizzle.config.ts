import { defineConfig } from "drizzle-kit";

import { env } from "./src/env";
import { unpooledUrl } from "./src/url";

export default defineConfig({
  out: "./migrations",
  schema: "./src/schema/index.ts",
  dialect: "postgresql",
  casing: "snake_case",
  dbCredentials: {
    // Migrations need a direct or session connection, not the pooler (#135).
    url: unpooledUrl(env),
  },
});
