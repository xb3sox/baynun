"use client";

import { Fragment, useState } from "react";

import { Trans, useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { RecordCell } from "@workspace/ui-web/record-list";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { RowMenu } from "~/modules/common/records/row-menu";
import { TurboLink } from "~/modules/common/turbo-link";

import { STATE_TONES } from "./channel-page";

import type { ItemState } from "../lib/channel-status";

/** Who answers, and how it is going: two columns, one line on a phone. */
export function AgentAndState({
  agentName,
  state,
  children,
}: {
  agentName: string | undefined;
  state: ItemState;
  /** The state in words. */
  children: string;
}) {
  const { t } = useTranslation("dashboard");
  const status = (
    <StatusDot tone={STATE_TONES[state]} className="shrink-0">
      {children}
    </StatusDot>
  );
  return (
    <>
      <RecordCell
        phone="below"
        label={t("channels.columns.agent")}
        className="max-md:flex max-md:items-center max-md:gap-x-1.5 max-md:pt-0.5"
      >
        <bdi className="max-md:truncate">
          {agentName ?? t("channels.whatsapp.unknownAgent")}
        </bdi>
        <span aria-hidden className="md:hidden">
          ·
        </span>
        <span className="shrink-0 md:hidden">{status}</span>
      </RecordCell>
      <RecordCell>{status}</RecordCell>
    </>
  );
}

/** Whole, and broken only where an address has a seam: after a dot, before @. */
export function EmailAddress({ address }: { address: string }) {
  return (
    <span className="font-medium wrap-anywhere">
      <bdi dir="ltr">
        {address.split(/(?<=\.)|(?=@)/).map((part, index) => (
          <Fragment key={index}>
            {index > 0 ? <wbr /> : null}
            {part}
          </Fragment>
        ))}
      </bdi>
    </span>
  );
}

/** Disconnecting is rare, so it waits in the row's menu and asks first. */
export function DisconnectMenu({
  name,
  agentName,
  label,
  title,
  body,
  isPending,
  onConfirm,
}: {
  /** The record's name, for the menu button. */
  name: string;
  agentName: string | undefined;
  label: string;
  title: string;
  body: string;
  isPending: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const [isAsking, setIsAsking] = useState(false);
  const agent = agentName ?? t("channels.whatsapp.unknownAgent");
  return (
    <>
      {isPending ? <Spinner aria-hidden="true" /> : null}
      <RowMenu name={name}>
        <DropdownMenuItem
          variant="destructive"
          disabled={isPending}
          onClick={() => setIsAsking(true)}
        >
          {label}
        </DropdownMenuItem>
      </RowMenu>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={title}
        description={`${body} ${t("channels.affected", {
          name: `\u2068${agent}\u2069`,
        })}`}
        confirmLabel={label}
        destructive
        pending={isPending}
        onConfirm={onConfirm}
      />
    </>
  );
}

/** A line whose `<support>` words open the contact page. */
export function SupportText({
  i18nKey,
}: {
  i18nKey: "channels.telegram.unconfiguredBody" | "channels.email.routingHint";
}) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <Trans
      t={t}
      i18n={i18n}
      i18nKey={i18nKey}
      components={{
        support: (
          <TurboLink
            href={pathsConfig.marketing.contact}
            className="text-foreground underline underline-offset-4"
          />
        ),
      }}
    />
  );
}
