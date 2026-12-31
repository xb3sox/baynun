"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { OptionRows } from "@workspace/ui-web/option-rows";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { errorMessage } from "~/modules/admin/users/table/error-message";
import { isolate } from "~/modules/common/records/format";

import type { Member } from "@workspace/auth";

export const UpdateMemberRoleModal = ({
  member,
  onClose,
}: {
  readonly member: Member;
  readonly onClose: () => void;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const formId = useId();
  const [role, setRole] = useState<MemberRole>(member.role);

  const update = useMutation({
    ...admin.mutations.organizations.members.update,
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        admin.queries.organizations.getMembers({
          id: member.organizationId,
        }),
      );
      await queryClient.invalidateQueries(
        admin.queries.users.getMemberships({
          id: member.userId,
        }),
      );
      toast.add({
        title: t("organization:members.update.role.success"),
        type: "success",
      });
      onClose();
    },
  });

  const handleOpenChange = (open: boolean) => {
    if (!open && !update.isPending) onClose();
  };
  const failure = errorMessage(update.error, t("common:error.general"));

  return (
    <Modal
      open
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent>
        <ModalHeader className="max-md:items-start max-md:text-start">
          <ModalTitle>
            {t("organization:members.update.role.title", {
              name: isolate(member.user.name),
            })}
          </ModalTitle>
          <ModalDescription>
            {t("organization:members.update.role.description")}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <form
            id={formId}
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (update.isPending) return;
              if (role === member.role) return onClose();
              update.mutate({
                id: member.organizationId,
                memberId: member.id,
                role,
              });
            }}
          >
            <OptionRows
              label={t("common:role")}
              value={role}
              onChange={setRole}
              disabled={update.isPending}
              options={Object.values(MemberRole).map((value) => ({
                value,
                label: t(value),
                description: t(`organization:roleSummary.${value}`),
              }))}
            />
            {failure && (
              <p role="alert" className="text-destructive text-sm">
                {failure}
              </p>
            )}
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button
                type="button"
                variant="outline"
                disabled={update.isPending}
              >
                {t("common:cancel")}
              </Button>
            }
          />
          <Button type="submit" form={formId} disabled={update.isPending}>
            {update.isPending && <Spinner />}
            {t("organization:members.update.role.cta")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
