"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useSyncExternalStore } from "react";

import { useTranslation } from "@workspace/i18n";
import { Label } from "@workspace/ui-web/label";
import { Switch } from "@workspace/ui-web/switch";

import {
  freshHandoffs,
  HANDOFF_ALERTS_KEY,
  parseAlertsSetting,
} from "../lib/handoff-alerts";
import { notificationKind } from "../lib/notifications";

import type { NotificationType } from "../lib/notifications";

interface AlertItem {
  id: string;
  type: NotificationType;
  title: string;
  readAt: string | null;
  resourceRef: string | null;
}

/**
 * Rings and shows a browser notification for each new handoff request, when
 * this browser opted in. Fed by the bell's polled notifications.
 */
export function useHandoffAlerts(
  items: AlertItem[] | undefined,
  conversationHref: (id: string) => string,
) {
  const { t } = useTranslation("dashboard");
  const router = useRouter();
  const enabled = useHandoffAlertsSetting();
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!items) return;
    const { fresh, seen: next } = freshHandoffs(seen.current, items);
    seen.current = next;
    if (!enabled || fresh.length === 0) return;
    playChime();
    if (!("Notification" in window) || Notification.permission !== "granted")
      return;
    for (const item of fresh) {
      const ref = item.resourceRef;
      const kind = notificationKind(item);
      showNotification(
        t(`inbox.notifications.kinds.${kind}`),
        {
          // Only a handoff still needs someone to take it over.
          ...(kind === "escalation"
            ? { body: t("inbox.notifications.alerts.body") }
            : {}),
          tag: `handoff-${item.id}`,
        },
        () => {
          if (ref) router.push(conversationHref(ref));
        },
      );
    }
  }, [items, enabled, t, router, conversationHref]);
}

/** The opt-in switch in the bell popover; asks for notification permission. */
export function HandoffAlertsToggle() {
  const { t } = useTranslation("dashboard");
  const id = useId();
  const enabled = useHandoffAlertsSetting();

  const onChange = async (next: boolean) => {
    writeSetting(next);
    if (
      next &&
      "Notification" in window &&
      Notification.permission === "default"
    ) {
      await Notification.requestPermission();
    }
  };

  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3">
      <Label
        htmlFor={id}
        className="flex min-w-0 flex-col items-start gap-0.5 font-normal"
      >
        <span className="text-sm">{t("inbox.notifications.alerts.label")}</span>
        <span className="text-muted-foreground text-[0.8125rem] leading-snug">
          {t("inbox.notifications.alerts.description")}
        </span>
      </Label>
      <Switch
        id={id}
        checked={enabled}
        onCheckedChange={(next) => void onChange(next)}
      />
    </div>
  );
}

const CHANGE_EVENT = "baynun:handoff-alerts-change";

function readSetting(): boolean {
  try {
    return parseAlertsSetting(window.localStorage.getItem(HANDOFF_ALERTS_KEY));
  } catch {
    return false;
  }
}

function writeSetting(next: boolean) {
  try {
    window.localStorage.setItem(HANDOFF_ALERTS_KEY, next ? "on" : "off");
  } catch {
    // Storage blocked (private mode): the switch simply stays off.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

const serverSetting = () => false;

/** Whether this browser opted in to handoff alerts. */
export function useHandoffAlertsSetting(): boolean {
  return useSyncExternalStore(subscribe, readSetting, serverSetting);
}

/**
 * Shows a page notification. Some browsers (Chrome on Android) only allow
 * notifications through a service worker and throw on the constructor; the
 * chime has already played, so the alert degrades to sound only.
 */
function showNotification(
  title: string,
  options: NotificationOptions,
  onClick: () => void,
) {
  try {
    const notice = new Notification(title, options);
    notice.addEventListener("click", () => {
      window.focus();
      onClick();
      notice.close();
    });
  } catch {
    // Constructor not allowed here: sound only.
  }
}

/** A short two-note chime made in the browser, so no audio file ships. */
function playChime() {
  try {
    const context = new AudioContext();
    const start = context.currentTime;
    for (const [index, frequency] of [880, 1320].entries()) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + index * 0.15;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.2, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.3);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.3);
    }
    window.setTimeout(() => void context.close(), 800);
  } catch {
    // No audio (blocked autoplay or no Web Audio): the notification still shows.
  }
}
