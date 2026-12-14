/**
 * Per-visitor daily cap on widget call minutes (issue #762): one anonymous
 * visitor (by IP) cannot burn a workspace's whole monthly voice quota. Each
 * minute a web call reserves is counted against the visitor's IP, per
 * workspace, in a UTC-day window of the shared rate-limit store.
 */
import { isIPv6 } from "node:net";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import {
  checkAndConsumeRateLimits,
  rateLimitIpKey,
} from "../abuse/rate-limiter";

/** Call minutes one visitor may reserve per workspace per UTC day. */
export const DEFAULT_VISITOR_DAILY_CALL_MINUTES = 20;

const DAY_MS = 86_400_000;

/** The deployment's cap (`WIDGET_VOICE_VISITOR_DAILY_MINUTES`), else the default. */
export function visitorDailyCallMinutes(): number {
  return (
    env.WIDGET_VOICE_VISITOR_DAILY_MINUTES ?? DEFAULT_VISITOR_DAILY_CALL_MINUTES
  );
}

/** Refusal once the visitor used today's minutes; the widget says "tomorrow". */
export const visitorMinutesExhausted = () =>
  new HttpException(HttpStatusCode.TOO_MANY_REQUESTS, {
    code: "voice.visitor_minutes_exhausted",
    message: "Call time for today is used up. Please try again tomorrow.",
  });

/**
 * The visitor a bucket counts: an IPv4 address, or an IPv6 address's /64
 * (one subscriber's usual allocation), so rotating the interface part of
 * an IPv6 address does not reset the cap.
 */
export function visitorKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped?.[1]) return mapped[1];
  if (!isIPv6(ip)) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::")
    ? [
        ...left,
        ...Array<string>(8 - left.length - right.length).fill("0"),
        ...right,
      ]
    : left;
  const prefix = groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16));
  return `${prefix.join(":")}::/64`;
}

/**
 * Counts up to `wanted` minutes against the visitor's daily cap and returns
 * how many were granted (fewer once the cap is reached). Fails closed (503)
 * when the store is down. Without a resolvable IP outside production there
 * is nothing to key on, so everything is granted (as other IP limits do).
 */
export async function reserveVisitorCallMinutes(input: {
  workspaceId: string;
  clientIp: string | null;
  wanted: number;
  now: Date;
  dailyMinutes?: number;
}): Promise<number> {
  if (input.wanted <= 0) return 0;
  const ipKey = rateLimitIpKey(input.clientIp);
  if (!ipKey) return input.wanted;
  const bucket = {
    scope: "ip" as const,
    key: `voice-minutes:${input.workspaceId}:${visitorKey(ipKey)}`,
    limit: input.dailyMinutes ?? visitorDailyCallMinutes(),
    windowMs: DAY_MS,
  };
  let granted = 0;
  while (granted < input.wanted) {
    const outcome = await checkAndConsumeRateLimits(
      [bucket],
      input.now.getTime(),
    );
    if (!outcome.allowed) break;
    granted += 1;
  }
  return granted;
}
