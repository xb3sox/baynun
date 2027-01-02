"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { sendWaitlistLaunchResponseSchema } from "@workspace/api/lib/waitlist-schema";
import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";

/** Admin API calls with the admin's session; the API checks the role. */
const inviteEntry = (id: string) =>
  handle(api.admin.waitlist[":id"].invite.$post)({ param: { id } });

const sendLaunch = () =>
  handle(api.admin.waitlist.launch.$post, {
    schema: sendWaitlistLaunchResponseSchema,
  })();

/** Holds a confirm dialog open while its email goes out, and says why it failed. */
const useConfirmedSend = (send: () => Promise<void>) => {
  const { t } = useTranslation("common");
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  return {
    isPending,
    dialog: {
      open: isOpen,
      onOpenChange: (open: boolean) => {
        setIsOpen(open);
        setError(null);
      },
      keepOpen: true,
      pending: isPending,
      error,
      onConfirm: () => {
        setError(null);
        startTransition(async () => {
          try {
            await send();
            setIsOpen(false);
            router.refresh();
          } catch {
            setError(t("error.general"));
          }
        });
      },
    },
    open: () => setIsOpen(true),
  };
};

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
  const { isPending, dialog, open } = useConfirmedSend(async () => {
    await inviteEntry(id);
    toast.add({ title: t("admin:waitlist.invited"), type: "success" });
  });
  const label = t(
    invited ? "admin:waitlist.reinvite" : "admin:waitlist.invite",
  );

  return (
    <>
      <Button size="sm" variant="outline" disabled={isPending} onClick={open}>
        {isPending ? <Spinner /> : null}
        {label}
      </Button>
      <ConfirmDialog
        {...dialog}
        // The address keeps its own order inside an Arabic sentence.
        title={t("admin:waitlist.inviteTitle", {
          email: `\u2066${email}\u2069`,
        })}
        description={t("admin:waitlist.inviteDescription")}
        confirmLabel={label}
      />
    </>
  );
};

/** Sends the launch email to the next batch of confirmed entries. */
export const LaunchButton = ({
  batch,
  disabled,
  describedBy,
}: {
  readonly batch: number;
  readonly disabled: boolean;
  readonly describedBy?: string;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const { isPending, dialog, open } = useConfirmedSend(async () => {
    const result = await sendLaunch();
    toast.add({
      title: t("admin:waitlist.launch.done", result),
      type: result.failed > 0 ? "error" : "success",
    });
  });

  return (
    <>
      <Button
        disabled={disabled || isPending}
        aria-describedby={describedBy}
        onClick={open}
      >
        {isPending ? <Spinner /> : null}
        {t("admin:waitlist.launch.cta")}
      </Button>
      <ConfirmDialog
        {...dialog}
        title={t("admin:waitlist.launch.title")}
        description={t("admin:waitlist.launch.description", { total: batch })}
        confirmLabel={t("admin:waitlist.launch.send")}
      />
    </>
  );
};
