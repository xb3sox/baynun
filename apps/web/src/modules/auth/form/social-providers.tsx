"use client";

import { useMutation } from "@tanstack/react-query";
import { memo, useEffect } from "react";

import { SocialProvider as SocialProviderType } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";

import envConfig from "../../../../env.client";
import { auth } from "../lib/api";
import { authErrorPath } from "../lib/invite-only";

import type { Icon } from "@workspace/ui-web/icons";

interface SocialProvidersProps {
  readonly providers: readonly SocialProviderType[];
  readonly redirectTo?: string;
  readonly context?: "signin" | "signup";
}

export const SocialIcons: Record<SocialProviderType, Icon> = {
  [SocialProviderType.GITHUB]: Icons.Github,
  [SocialProviderType.GOOGLE]: Icons.Google,
  [SocialProviderType.APPLE]: Icons.Apple,
};

/** Brand names, spelled as each brand does; never translated. */
export const PROVIDER_NAMES: Record<SocialProviderType, string> = {
  [SocialProviderType.GITHUB]: "GitHub",
  [SocialProviderType.GOOGLE]: "Google",
  [SocialProviderType.APPLE]: "Apple",
};

const SocialProvider = ({
  provider,
  redirectTo,
  context,
  isSubmitting,
  onClick,
}: {
  provider: SocialProviderType;
  isSubmitting: boolean;
  onClick: () => void;
  context?: "signin" | "signup";
  redirectTo?: string;
}) => {
  const { t } = useTranslation("common");
  const Icon = SocialIcons[provider];

  useEffect(() => {
    const googleOneTapClientId = envConfig.NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID;
    if (
      provider === SocialProviderType.GOOGLE &&
      googleOneTapClientId &&
      !googleOneTapClientId.startsWith("<")
    ) {
      void authClient.oneTap({
        context,
        callbackURL: redirectTo,
      });
    }
  }, [provider, context, redirectTo]);

  return (
    <Button
      key={provider}
      variant="outline"
      type="button"
      size="lg"
      className="relative flex-1 gap-2"
      disabled={isSubmitting}
      onClick={onClick}
    >
      {isSubmitting ? (
        <Spinner />
      ) : (
        <>
          <Icon className="size-5 dark:brightness-125" />
          <span className="leading-none" translate="no">
            {PROVIDER_NAMES[provider]}
          </span>
        </>
      )}

      {authClient.isLastUsedLoginMethod(provider) && (
        <Badge className="absolute -end-4 top-0 z-10 -translate-y-1/2 shadow-sm">
          {t("lastUsed")}
        </Badge>
      )}
    </Button>
  );
};

export const SocialProviders = memo<SocialProvidersProps>(
  ({ providers, redirectTo = pathsConfig.dashboard.user.index, context }) => {
    const signIn = useMutation(auth.mutations.signIn.social);

    if (providers.length === 0) return null;

    return (
      <div className="flex flex-wrap gap-2">
        {providers.map((provider) => (
          <SocialProvider
            key={provider}
            provider={provider}
            redirectTo={redirectTo}
            context={context}
            isSubmitting={
              signIn.isPending && signIn.variables.provider === provider
            }
            onClick={() =>
              signIn.mutate({
                provider,
                callbackURL: redirectTo,
                errorCallbackURL: authErrorPath(redirectTo),
              })
            }
          />
        ))}
      </div>
    );
  },
);

SocialProviders.displayName = "SocialProviders";
