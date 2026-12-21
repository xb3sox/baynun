/** @import { Bundle, Z } from "./types" */
import { apiUrl } from "./client.js";

/**
 * Custom auth with a workspace API key (Settings → Integrations). The test
 * call names the connection after the workspace.
 */
export const authentication = {
  type: "custom",
  fields: [
    {
      key: "apiKey",
      label: "API key",
      required: true,
      type: "password",
      helpText:
        "Create a key in Baynun under Settings → Integrations with the scopes `messages:send`, `webhooks:manage` and `knowledge:write`. It starts with `baynun_`.",
    },
  ],
  /**
   * @param {Z} z
   * @param {Bundle} _bundle
   */
  test: async (z, _bundle) => {
    const response = await z.request({ url: apiUrl("/me"), method: "GET" });
    return response.data;
  },
  /**
   * Zapier passes the test's result as `bundle.inputData`.
   * @param {Z} _z
   * @param {Bundle} bundle
   * @returns {string}
   */
  connectionLabel: (_z, bundle) => {
    const workspace = /** @type {{ name?: unknown } | undefined} */ (
      bundle.inputData.workspace
    );
    return typeof workspace?.name === "string" ? workspace.name : "Baynun";
  },
};
