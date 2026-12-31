"use client";

import { useTranslation } from "@workspace/i18n";

import { CountryAccessCard } from "./country-access-card";
import { IdentityVerificationCard } from "./identity-verification-card";
import { PreChatFormCard } from "./pre-chat-form-card";

/** Who can write to the agent, and what they tell it first. */
export function DeployAccess({
  orgId,
  agentId,
  canEdit,
  isAdmin,
  onInvalid,
}: {
  orgId: string;
  agentId: string;
  canEdit: boolean;
  isAdmin: boolean;
  /** Shows this tab: a Save pressed on another one found a problem here. */
  onInvalid: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex flex-col gap-6">
      {/* Once for the page: every setting here works the same way. */}
      <p className="text-muted-foreground text-sm">
        {t(
          canEdit ? "agents.deploy.appliesHint" : "agents.appearance.readOnly",
        )}
      </p>
      <div className="flex flex-col gap-6">
        <PreChatFormCard
          orgId={orgId}
          agentId={agentId}
          canEdit={canEdit}
          onInvalid={onInvalid}
        />
        <CountryAccessCard
          orgId={orgId}
          agentId={agentId}
          canEdit={canEdit}
          onInvalid={onInvalid}
        />
        <IdentityVerificationCard orgId={orgId} canManage={isAdmin} />
      </div>
    </div>
  );
}
