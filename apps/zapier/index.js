/**
 * Baynun for Zapier (issue #495). Plain app definition: Zapier's runtime
 * (`zapier-platform-core`) loads it. See README.md for publishing.
 */
/** @import { Action } from "./src/types" */
import { authentication } from "./src/authentication.js";
import { addApiKey } from "./src/client.js";
import { addKnowledgeText, sendMessage } from "./src/creates.js";
import {
  agentList,
  conversationHandedOff,
  conversationResolved,
  newConversation,
  newLead,
} from "./src/triggers.js";

/**
 * Must equal the installed `zapier-platform-core` version when the app is
 * pushed (`zapier push` checks it); bump both together.
 */
export const PLATFORM_VERSION = "17.0.0";

/**
 * @param {Action[]} items
 * @returns {Record<string, Action>}
 */
const byKey = (items) =>
  Object.fromEntries(items.map((item) => [item.key, item]));

const app = {
  version: "1.0.0",
  platformVersion: PLATFORM_VERSION,
  authentication,
  beforeRequest: [addApiKey],
  triggers: byKey([
    newConversation,
    newLead,
    conversationHandedOff,
    conversationResolved,
    agentList,
  ]),
  creates: byKey([sendMessage, addKnowledgeText]),
};

export default app;
