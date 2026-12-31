"use client";

import { useQuery } from "@tanstack/react-query";

import { inbox } from "~/modules/inbox/lib/api";

import { dialogNoticeKey, willReachOnWhatsApp } from "./notice";
import { effectiveTime } from "./state";

import type { DialogTarget } from "../components/action-dialog";

/**
 * What the customer hears of an action, before staff take it. On WhatsApp that
 * depends on their last message, so it is looked up; null until it is known.
 */
export function useCustomerNotice(
  organizationId: string,
  { appointment, action }: DialogTarget,
) {
  const isWhatsApp = appointment.channel === "whatsapp";
  const conversation = useQuery({
    ...inbox.queries.conversation(organizationId, appointment.conversationId),
    enabled: isWhatsApp,
    // What was read earlier says little about the window now.
    staleTime: 0,
  });
  const thread = conversation.data?.conversation.whatsapp;
  const needsTemplate =
    !!thread && !thread.windowOpen && !thread.optedOut && action !== "reject";
  const templates = useQuery({
    ...inbox.queries.templates(organizationId, thread?.connectionId ?? ""),
    enabled: needsTemplate,
  });

  if (isWhatsApp && conversation.isPending) return null;
  if (needsTemplate && templates.isPending) return null;
  const willReach =
    thread &&
    willReachOnWhatsApp(thread, action, templates.data?.templates, {
      // Confirming and moving always send the time that is chosen here.
      hasTime: action !== "cancel" || effectiveTime(appointment) !== null,
      hasService: Boolean(appointment.service?.trim()),
    });
  if (willReach === undefined) return dialogNoticeKey(appointment.channel);
  return willReach
    ? ("dialog.notice.whatsappWill" as const)
    : ("dialog.notice.whatsappWont" as const);
}
