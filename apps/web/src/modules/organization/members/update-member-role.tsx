"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";

import { getAllRolesAtOrBelow, updateMemberSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import {
  Modal,
  ModalTrigger,
  ModalTitle,
  ModalHeader,
  ModalContent,
  ModalDescription,
  ModalClose,
  ModalFooter,
  ModalBody,
} from "@workspace/ui-web/modal";
import {
  Select,
  SelectItem,
  SelectValue,
  SelectContent,
  SelectTrigger,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";

import type { Member } from "@workspace/auth";

interface UpdateMemberRoleModalProps {
  readonly member: Member;
  readonly render?: React.ReactElement;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

export const UpdateMemberRoleModal = ({
  member,
  render,
  open: _open,
  onOpenChange: _onOpenChange,
}: UpdateMemberRoleModalProps) => {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const controlled = _open !== undefined;
  const open = controlled ? _open : uncontrolledOpen;
  const { role: activeRole } = usePermission({ member: ["update"] });

  const onOpenChange = (nextOpen: boolean) => {
    if (!controlled) {
      setUncontrolledOpen(nextOpen);
    }
    _onOpenChange?.(nextOpen);
  };

  const form = useForm({
    resolver: standardSchemaResolver(updateMemberSchema.pick({ role: true })),
    defaultValues: {
      role: member.role,
    },
  });

  const updateMemberRole = useMutation({
    ...organization.mutations.members.updateRole,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        organization.queries.members.getAll({ id: member.organizationId }),
      );
      toast.add({ title: t("members.update.role.success"), type: "success" });
      onOpenChange(false);
      form.reset();
    },
  });

  const roles = (activeRole ? getAllRolesAtOrBelow(activeRole) : []).map(
    (role) => ({
      value: role,
      label: t(role),
    }),
  );

  return (
    <Modal open={open} drawer={{ onOpenChange }} dialog={{ onOpenChange }}>
      {render && <ModalTrigger render={render} />}
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {t("members.update.role.title", {
              name: member.user.name,
            })}
          </ModalTitle>
          <ModalDescription>
            {t("members.update.role.description")}
          </ModalDescription>
        </ModalHeader>

        <ModalBody>
          <form
            id="update-member-role-form"
            onSubmit={form.handleSubmit((data) =>
              updateMemberRole.mutateAsync({
                memberId: member.id,
                role: data.role ?? member.role,
              }),
            )}
          >
            <Controller
              name="role"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="update-member-role">
                    {t("role")}
                  </FieldLabel>
                  <Select
                    items={roles}
                    value={field.value}
                    onValueChange={field.onChange}
                    disabled={form.formState.isSubmitting}
                  >
                    <SelectTrigger
                      id="update-member-role"
                      aria-describedby="update-role-summary"
                      className="w-full"
                      aria-invalid={fieldState.invalid}
                    >
                      <SelectValue placeholder={t("role")} />
                    </SelectTrigger>
                    <SelectContent>
                      {roles.map((role) => (
                        <SelectItem key={role.value} value={role.value}>
                          {role.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription id="update-role-summary" aria-live="polite">
                    {t(`organization:roleSummary.${field.value ?? "member"}`)}
                  </FieldDescription>
                  {fieldState.invalid && (
                    <FieldError errors={[fieldState.error]} />
                  )}
                </Field>
              )}
            />
          </form>
        </ModalBody>

        <ModalFooter>
          <ModalClose
            render={<Button variant="outline">{t("cancel")}</Button>}
          />
          <Button
            type="submit"
            form="update-member-role-form"
            disabled={form.formState.isSubmitting}
          >
            {form.formState.isSubmitting ? <Spinner /> : t("update")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
