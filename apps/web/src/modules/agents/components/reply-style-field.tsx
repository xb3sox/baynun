"use client";

import { useTranslation } from "@workspace/i18n";
import { OptionRows } from "@workspace/ui-web/option-rows";

import { AGENT_REPLY_STYLES } from "../lib/flow-agent";

import type { AgentReplyStyle } from "../lib/flow-agent";

/** How the agent writes Arabic: Saudi dialect, MSA or the customer's own. */
export function ReplyStyleField({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string;
  value: AgentReplyStyle;
  onChange: (value: AgentReplyStyle) => void;
}) {
  const { t } = useTranslation("dashboard");
  const labelId = `${idPrefix}-reply-style-label`;

  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="text-sm font-medium">
        {t("agents.create.settings.replyStyle.label")}
      </span>
      <OptionRows
        labelledBy={labelId}
        value={value}
        onChange={onChange}
        options={AGENT_REPLY_STYLES.map((style) => ({
          value: style,
          label: t(`agents.create.settings.replyStyle.${style}`),
        }))}
      />
    </div>
  );
}
