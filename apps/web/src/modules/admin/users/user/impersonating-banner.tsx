"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";

/** Room for the 44 px button on phones. */
const BANNER_HEIGHT = "3rem";

export const ImpersonatingBanner = () => {
  const { t } = useTranslation("common");
  const session = authClient.useSession();
  const router = useLocaleRouter();

  const userId = session.data?.user.id;
  const isImpersonating = !!session.data?.session.impersonatedBy;

  // Calls the auth client directly: importing the admin API module here would
  // put its schemas in every page's first-load JS (this sits in the root layout).
  const stop = useMutation({
    mutationKey: ["admin", "users", "impersonate", "stop"],
    mutationFn: () => authClient.admin.stopImpersonating(),
    onSuccess: async () => {
      await session.refetch();
      router.replace(
        userId
          ? pathsConfig.admin.users.user(userId)
          : pathsConfig.admin.users.index,
      );
    },
  });

  useEffect(() => {
    if (!isImpersonating) {
      return;
    }

    document.body.style.setProperty("--banner-height", BANNER_HEIGHT);
    document.body.style.paddingTop = BANNER_HEIGHT;
    // Rendered by the signed-in segments: leaving them removes the banner.
    return () => {
      document.body.style.removeProperty("--banner-height");
      document.body.style.paddingTop = "0";
    };
  }, [isImpersonating]);

  if (!isImpersonating) {
    return null;
  }

  return (
    <div className="fixed start-0 top-0 z-50 flex h-(--banner-height,3rem) w-full items-center justify-center gap-2 bg-(--stage-indigo) px-4 text-(--stage-indigo-ink)">
      <span className="truncate text-sm">
        {t("impersonating")}{" "}
        <span className="font-medium">{session.data?.user.email}</span>
      </span>

      <Button
        variant="band"
        onClick={() => stop.mutate()}
        disabled={stop.isPending}
        size="xs"
      >
        {stop.isPending ? (
          <Spinner className="size-3" />
        ) : (
          t("impersonatingEnd")
        )}
      </Button>
    </div>
  );
};
