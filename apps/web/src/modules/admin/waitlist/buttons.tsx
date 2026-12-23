"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { sendWaitlistLaunchResponseSchema } from "@workspace/api/lib/waitlist-schema";
import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";

/** Admin API calls with the admin's session; the API checks the role. */
const inviteEntry = (id: string) =>
  handle(api.admin.waitlist[":id"].invite.$post)({ param: { id } });

const sendLaunch = () =>
  handle(api.admin.waitlist.launch.$post, {
    schema: sendWaitlistLaunchResponseSchema,
  })();

/** Emails one confirmed entry its beta signup link (issue #582). */
export const InviteButton = ({
  id,
  email,
  invited,
}: {
  readonly id: string;
  readonly email: string;
  readonly invited: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const handleClick = () => {
    if (!window.confirm(t("admin:waitlist.confirmOne", { email }))) return;
    startTransition(async () => {
      try {
        await inviteEntry(id);
        toast.add({ title: t("admin:waitlist.invited"), type: "success" });
        router.refresh();
      } catch {
        toast.add({ title: t("common:error.general"), type: "error" });
      }
    });
  };

  return (
    <Button
      size="sm"
      variant={invited ? "outline" : "default"}
      disabled={isPending}
      onClick={handleClick}
    >
      {isPending ? <Spinner /> : <Icons.Send aria-hidden />}
      {t(invited ? "admin:waitlist.reinvite" : "admin:waitlist.invite")}
    </Button>
  );
};

/** Sends the launch email to the next batch of confirmed entries. */
export const LaunchButton = ({
  batch,
  disabled,
}: {
  readonly batch: number;
  readonly disabled: boolean;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const handleClick = () => {
    if (!window.confirm(t("admin:waitlist.launch.confirm", { batch }))) return;
    startTransition(async () => {
      try {
        const result = await sendLaunch();
        router.refresh();
        toast.add({
          title: t("admin:waitlist.launch.done", result),
          type: result.failed > 0 ? "error" : "success",
        });
      } catch {
        toast.add({ title: t("common:error.general"), type: "error" });
      }
    });
  };

  return (
    <Button disabled={disabled || isPending} onClick={handleClick}>
      {isPending ? <Spinner /> : <Icons.Mail aria-hidden />}
      {t("admin:waitlist.launch.cta")}
    </Button>
  );
};
