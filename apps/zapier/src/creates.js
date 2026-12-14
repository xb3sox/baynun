/** @import { Action, Bundle, Z } from "./types" */
import { apiUrl } from "./client.js";

const agentField = {
  key: "agentId",
  label: "Agent",
  required: true,
  dynamic: "agent_list.id.name",
  helpText: "The Baynun agent to use.",
};

/** @type {Action} */
export const sendMessage = {
  key: "send_message",
  noun: "Message",
  display: {
    label: "Send Message",
    description:
      "Sends a message to an agent and returns its answer (a new conversation each time).",
  },
  operation: {
    inputFields: [
      agentField,
      { key: "message", label: "Message", required: true, type: "text" },
      {
        key: "visitorId",
        label: "Visitor ID",
        required: false,
        helpText:
          "Optional id of the person on your side (8 to 64 characters), to recognise them across calls.",
      },
      {
        key: "language",
        label: "Notice language",
        required: false,
        choices: { ar: "Arabic", en: "English" },
        helpText: "Language of system notices. The answer follows the message.",
      },
    ],
    /**
     * @param {Z} z
     * @param {Bundle} bundle
     */
    perform: async (z, bundle) => {
      const { agentId, message, visitorId, language } = bundle.inputData;
      const response = await z.request({
        url: apiUrl("/messages"),
        method: "POST",
        body: {
          publicId: agentId,
          message,
          ...(visitorId ? { visitorId } : {}),
          ...(language ? { language } : {}),
        },
      });
      return response.data;
    },
    sample: {
      conversationId: "conv_sample",
      messageId: "msg_sample",
      answer: "We open at 9 in the morning.",
      citations: [],
    },
  },
};

/** @type {Action} */
export const addKnowledgeText = {
  key: "add_knowledge_text",
  noun: "Knowledge",
  display: {
    label: "Add Text to Knowledge",
    description:
      "Adds text to an agent's knowledge as a new source. It is indexed within minutes.",
  },
  operation: {
    inputFields: [
      agentField,
      {
        key: "name",
        label: "Title",
        required: true,
        helpText: "Shown as the source name in the agent's knowledge.",
      },
      { key: "text", label: "Text", required: true, type: "text" },
    ],
    /**
     * @param {Z} z
     * @param {Bundle} bundle
     */
    perform: async (z, bundle) => {
      const { agentId, name, text } = bundle.inputData;
      const response = await z.request({
        url: apiUrl("/knowledge/text"),
        method: "POST",
        body: { agentId, name, text },
      });
      return response.data;
    },
    sample: { sourceId: "src_sample", jobId: "job_sample", status: "queued" },
  },
};
