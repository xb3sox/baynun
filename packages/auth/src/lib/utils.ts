import * as z from "zod";

import {
  getOrigin,
  matchesPattern,
  mergeSearchParams,
} from "@workspace/shared/utils";

import { MemberRole, UserRole } from "../types";

import type { User } from "../types";

export const trustedOrigins = [
  /* Needed only for Apple ID authentication */
  "https://appleid.apple.com",
  ...(process.env.NODE_ENV !== "production"
    ? ["http://localhost*", "https://localhost*"]
    : []),
];

const isTrustedOrigin = (candidate: string, request?: Request) => {
  try {
    const _url = new URL(candidate);
  } catch {
    return false;
  }

  const origins = [
    ...trustedOrigins,
    ...(request?.url ? [new URL(request.url).origin] : []),
  ];

  return origins.some((origin) => matchesPattern(candidate, origin));
};

export const getUrl = ({
  request,
  url,
  type,
}: {
  request?: Request;
  url?: string;
  type?: string;
}) => {
  const passedUrl = request?.headers.get("x-url");

  let resultUrl: URL;

  if (passedUrl && isTrustedOrigin(passedUrl, request)) {
    // Base on x-url; merge in params from provided `url` without overwriting existing keys
    resultUrl = new URL(passedUrl);
    if (url) {
      const urlObj = new URL(url, getOrigin(resultUrl.toString()) ?? undefined);
      mergeSearchParams(resultUrl, urlObj, { overwrite: false });
    }
  } else {
    // For web, use the provided URL or fall back to the request URL
    resultUrl = new URL(url ?? request?.url ?? "");
  }

  if (type) {
    resultUrl.searchParams.set("type", type);
  }

  return resultUrl;
};

const hierarchy: MemberRole[] = [
  MemberRole.MEMBER,
  MemberRole.ADMIN,
  MemberRole.OWNER,
];

export const generateName = (email?: string) => {
  return email?.split("@")[0]?.trim() ?? "Anonymous";
};

/** The name a new account is stored with; a blank one comes from the email. */
export const resolveUserName = (user: { name?: string; email: string }) =>
  user.name?.trim() || generateName(user.email);

/**
 * A generated gradient avatar as an inline SVG data URL, stable per name.
 * Used for seeded users: `data:` is in the web app's img-src, so it renders
 * under the production CSP without allowing a remote avatar host.
 */
export const getPlaceholderAvatar = (name: string) => {
  let hash = 0;
  for (const char of name) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  }
  const hue = hash % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 60%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 70% 45%)"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

export const getAllRolesAtOrBelow = (role: MemberRole): MemberRole[] => {
  const idx = hierarchy.indexOf(role);
  if (idx === -1) return [];

  return hierarchy.slice(0, idx + 1);
};

export const getAllRolesAtOrAbove = (role: MemberRole): MemberRole[] => {
  const idx = hierarchy.indexOf(role);
  if (idx === -1) return [];
  return hierarchy.slice(idx, hierarchy.length);
};

export const hasAdminPermission = (user: User) =>
  user.role?.split(",").includes(UserRole.ADMIN) ?? false;

/**
 * Anonymous (guest) and unverified-email users must not create organizations
 * or spend AI. Checked independently of whether the anonymous plugin is on.
 */
export const isVerifiedUser = (user: {
  isAnonymous?: boolean | null;
  emailVerified?: boolean | null;
}): boolean => !user.isAnonymous && user.emailVerified === true;

export const toMemberRole = (role: unknown): MemberRole => {
  if (z.enum(MemberRole).safeParse(role).success) {
    return z.enum(MemberRole).parse(role);
  }

  return MemberRole.MEMBER;
};

/**
 * Workspace "require 2FA for owners and admins" policy (issue #151): true
 * when the member must enable TOTP before using org-scoped routes. Members
 * are never affected. `role` may be a comma-separated Better Auth role list.
 */
export const isBlockedByTwoFactorPolicy = ({
  required,
  role,
  twoFactorEnabled,
}: {
  required: boolean;
  role: string;
  twoFactorEnabled: boolean | null | undefined;
}): boolean =>
  required &&
  !twoFactorEnabled &&
  role
    .split(",")
    .map((value) => toMemberRole(value.trim()))
    .some((value) => getAllRolesAtOrAbove(MemberRole.ADMIN).includes(value));
