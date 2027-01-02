import { zValidator } from "@hono/zod-validator";
import { createMiddleware } from "hono/factory";

import {
  getAllRolesAtOrAbove,
  hasAdminPermission,
  isVerifiedUser,
} from "@workspace/auth";
import { MemberRole } from "@workspace/auth";
import {
  auth,
  isBlockedByOrganizationTwoFactorPolicy,
} from "@workspace/auth/server";
import { getValidationLocale } from "@workspace/i18n";
import { getLocaleFromRequest } from "@workspace/i18n/server";
import { HttpStatusCode, NodeEnv } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "./env";

import type { Permissions, User } from "@workspace/auth";
import type { ValidationTargets } from "hono";
import type { $ZodRawIssue, $ZodType } from "zod/v4/core";

/**
 * Reads that hand out data in bulk or show keys and connections: exports, API
 * keys, secrets, webhooks, the widget identity secret. Also the way back from
 * a sign-in at another service (`/callback`), which stores a connection.
 */
const SENSITIVE_READ =
  /\/(?:callback|export|api-keys|secrets|webhooks|widget-identity)(?:\/|$)/;

/**
 * Ordinary reads trust the session's cookie copy for up to 5 minutes. A write
 * or a sensitive read asks the database, so a session that was signed out
 * changes and exports nothing.
 */
const needsLiveSession = ({ method, path }: { method: string; path: string }) =>
  !["GET", "HEAD", "OPTIONS"].includes(method) || SENSITIVE_READ.test(path);

/**
 * Reusable middleware that enforces users are logged in before running the
 * procedure
 */
export const enforceAuth = createMiddleware<{
  Variables: {
    user: User;
  };
}>(async (c, next) => {
  const session = await auth.api.getSession({
    headers: c.req.raw.headers,
    query: { disableCookieCache: needsLiveSession(c.req) },
  });
  const user = session?.user ?? null;

  if (!user) {
    throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
      code: "error.unauthorized",
    });
  }

  c.set("user", user);
  await next();
});

/**
 * Blocks anonymous and unverified-email users. Use after `enforceAuth` on
 * endpoints that spend AI/embedding budget or create tenant resources.
 */
export const enforceVerifiedUser = createMiddleware<{
  Variables: {
    user: User;
  };
}>(async (c, next) => {
  if (!isVerifiedUser(c.var.user)) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }

  await next();
});

/**
 * Same as `enforceVerifiedUser`, but lets safe (read-only) methods through so
 * existing members keep read access; reads stay protected by membership checks.
 */
export const enforceVerifiedUserOnWrites = createMiddleware<{
  Variables: {
    user: User;
  };
}>(async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    await next();
    return;
  }
  await enforceVerifiedUser(c, next);
});

/**
 * Reusable middleware that enforces that the authenticated user
 * has global admin permissions
 */
export const enforceAdmin = createMiddleware<{
  Variables: {
    user: User;
  };
}>(async (c, next) => {
  const user = c.var.user;

  if (!hasAdminPermission(user)) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }

  await next();
});

/**
 * Reusable middleware that enforces that the authenticated user
 * has the specified permissions in the user scope
 */
export const enforceUserPermission = ({
  permissions,
}: {
  permissions: Permissions;
}) =>
  createMiddleware<{ Variables: { user: User } }>(async (c, next) => {
    const hasPermission = await auth.api.hasPermission({
      body: {
        permissions,
      },
      headers: c.req.raw.headers,
    });

    if (!hasPermission.success) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "error.forbidden",
      });
    }

    await next();
  });

/**
 * Middleware to enforce that the authenticated user has the required permissions
 * for a given organization before allowing access to the route handler.
 */
export const enforceOrganizationPermission = ({
  organizationId,
  permissions,
}: {
  organizationId?: string;
  permissions: Permissions;
}) =>
  createMiddleware<{
    Variables: {
      user: User;
    };
  }>(async (c, next) => {
    try {
      const hasPermission = await auth.api.hasPermission({
        body: {
          organizationId,
          permissions,
        },
        headers: c.req.raw.headers,
      });

      if (!hasPermission.success) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "error.forbidden",
        });
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "error.forbidden",
      });
    }

    await next();
  });

/**
 * Issue #151: blocks owners/admins without TOTP from routes under
 * `/:id/...` when the workspace requires 2FA for owners and admins. Members,
 * non-members and workspaces with the policy off pass through.
 */
export const enforceOrganizationTwoFactor = createMiddleware<{
  Variables: {
    user: User;
  };
}>(async (c, next) => {
  const organizationId = c.req.param("id");

  if (organizationId) {
    await assertOrganizationTwoFactor({
      organizationId,
      userId: c.var.user.id,
    });
  }

  await next();
});

/**
 * Issue #151: throws 403 `error.twoFactorRequired` when the workspace
 * requires 2FA and this user is an owner/admin of it without TOTP. For
 * workspace-scoped routes outside `/organizations/:id/*` (billing, AI).
 */
export const assertOrganizationTwoFactor = async ({
  organizationId,
  userId,
}: {
  organizationId: string;
  userId: string;
}): Promise<void> => {
  if (
    await isBlockedByOrganizationTwoFactorPolicy({ organizationId, userId })
  ) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.twoFactorRequired",
    });
  }
};

/**
 * Middleware to enforce that the authenticated user is at least a member
 * of the given organization before allowing access to the route handler.
 */
export const enforceMembership = ({
  organizationId,
  role = MemberRole.MEMBER,
}: {
  organizationId: string;
  role?: MemberRole;
}) =>
  createMiddleware<{
    Variables: {
      user: User;
    };
  }>(async (c, next) => {
    const user = c.var.user;
    try {
      const { members } = await auth.api.listMembers({
        query: {
          organizationId,
          filterField: "userId",
          filterValue: user.id,
          filterOperator: "eq",
        },
        headers: c.req.raw.headers,
      });

      const member = members.find((member) => member.userId === user.id);

      if (!member || !getAllRolesAtOrAbove(role).includes(member.role)) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "error.forbidden",
        });
      }
    } catch {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "error.forbidden",
      });
    }

    await next();
  });

/**
 * Middleware for adding an articifial delay in development.
 *
 * You can remove this if you don't like it, but it can help catch unwanted waterfalls by simulating
 * network latency that would occur in production but not in local development.
 */
export const delay = createMiddleware(async (_, next) => {
  if (env.NODE_ENV === NodeEnv.DEVELOPMENT) {
    // artificial delay in dev 100-500ms
    const waitMs = Math.floor(Math.random() * 400) + 100;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  await next();
});

/**
 * Middleware for setting the language based on the cookie and accept-language header.
 */
export const localize = createMiddleware<{
  Variables: {
    locale: string;
  };
}>(async (c, next) => {
  const locale = getLocaleFromRequest(c.req.raw);
  c.set("locale", locale);
  await next();
});

/**
 * Middleware for validating the request input using Zod.
 */
export const validate = <
  T extends $ZodType,
  Target extends keyof ValidationTargets,
>(
  target: Target,
  schema: T,
) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) {
      const error = result.error.issues[0];

      if (!error) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY);
      }

      const locale =
        "locale" in c.var && typeof c.var.locale === "string"
          ? c.var.locale
          : getLocaleFromRequest(c.req.raw);
      const mapped = getValidationLocale(locale)().localeError(
        error as $ZodRawIssue,
      );
      const message =
        (typeof mapped === "string" ? mapped : mapped?.message) ??
        error.message;

      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: error.code,
        message,
      });
    }
  });
