"use client";

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { toast } from "@workspace/ui-web/toast";

import {
  AvatarForm,
  AvatarFormErrorMessage,
  AvatarFormInput,
  AvatarFormPreview,
  AvatarFormRemoveButton,
} from "~/modules/common/avatar-form";
import { PersonAvatar } from "~/modules/common/records/person-avatar";

import { user as userApi } from "../../lib/api";

import type { User } from "@workspace/auth";

/** The person's picture. It saves as soon as one is chosen or removed. */
export const EditAvatar = ({ user }: { readonly user: User }) => {
  const { t } = useTranslation(["common", "auth"]);
  const router = useRouter();
  const updateUser = useMutation({
    ...userApi.mutations.update,
    // The picture form shows the error.
    onError: () => undefined,
  });

  const handleSaved = (title: string) => {
    toast.add({ title, type: "success" });
    router.refresh();
  };

  return (
    <AvatarForm
      id={user.id}
      scope="user"
      image={user.image}
      update={(image) => updateUser.mutateAsync({ image })}
    >
      <div className="flex items-start gap-4">
        <AvatarFormPreview
          className="size-14"
          fallback={
            <PersonAvatar
              name={user.name || user.email}
              className="size-14 text-xl"
            />
          }
        />
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <AvatarFormInput
              aria-label={t("account.avatar.change")}
              onUpload={() => handleSaved(t("account.avatar.update.success"))}
              className={cn(
                buttonVariants({ variant: "outline" }),
                "has-focus-visible:outline-ring relative has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-solid",
              )}
            >
              {t("account.avatar.change")}
            </AvatarFormInput>
            <AvatarFormRemoveButton
              variant="ghost"
              size="default"
              aria-label={t("account.avatar.removeLabel")}
              onRemove={() => handleSaved(t("account.avatar.remove.success"))}
            >
              {t("remove")}
            </AvatarFormRemoveButton>
          </div>
          <p className="text-muted-foreground text-sm">
            {t("account.avatar.info")}
          </p>
          <AvatarFormErrorMessage />
        </div>
      </div>
    </AvatarForm>
  );
};
