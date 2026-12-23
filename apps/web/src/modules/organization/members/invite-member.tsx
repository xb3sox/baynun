"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useFieldArray, useForm } from "react-hook-form";
import * as z from "zod";

import {
  getAllRolesAtOrBelow,
  inviteMemberSchema,
  MemberRole,
} from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
} from "@workspace/ui-web/modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { usePermission } from "~/modules/organization/hooks/use-permission";
import { organization } from "~/modules/organization/lib/api";

interface InviteMemberProps {
  organizationId: string;
}

/**
 * "Invite members" in the Team page header; the form opens in a dialog
 * (a drawer on phones) and closes once every invitation is sent (#292).
 */
export const InviteMember = ({ organizationId }: InviteMemberProps) => {
  const { t } = useTranslation(["common", "organization"]);
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const permission = usePermission({ invitation: ["create"] });

  const schema = z.object({
    invites: z.array(inviteMemberSchema).min(1),
  });

  const form = useForm({
    resolver: standardSchemaResolver(schema),
    defaultValues: {
      invites: [{ email: "", role: MemberRole.MEMBER }],
    },
  });

  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "invites",
  });

  const inviteMember = useMutation(organization.mutations.members.invite);

  const onSubmit = async (data: z.infer<typeof schema>) => {
    // Enter can submit before the role loads; wait for a known permission.
    if (!permission.allowed) return;
    const results = await Promise.allSettled(
      data.invites.map((invite) =>
        inviteMember.mutateAsync({ ...invite, organizationId }),
      ),
    );

    const failedInvites = results
      .map((result, idx) =>
        result.status === "rejected" ? data.invites[idx] : null,
      )
      .filter(Boolean);

    const successCount = data.invites.length - failedInvites.length;
    if (successCount > 0) {
      toast.add({
        title: t("members.invite.success", { count: successCount }),
        type: "success",
      });
    }

    if (failedInvites.length > 0) {
      form.reset({ invites: failedInvites });
    } else {
      form.reset(undefined, { keepDefaultValues: true });
      setOpen(false);
    }

    await queryClient.invalidateQueries(
      organization.queries.invitations.getAll({ id: organizationId }),
    );
  };

  const hasInvitePermission = permission.allowed;

  const roles = (
    permission.role ? getAllRolesAtOrBelow(permission.role) : []
  ).map((role) => ({
    value: role,
    label: t(role),
  }));

  if (permission.isLoading) {
    return <Skeleton className="h-10 w-36" />;
  }

  // Members without the right see no invite button at all.
  if (!hasInvitePermission) {
    return null;
  }

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: setOpen }}
      drawer={{ onOpenChange: setOpen }}
    >
      <ModalTrigger
        render={
          <Button>
            <Icons.Plus aria-hidden className="size-4" />
            {t("members.inviteCta")}
          </Button>
        }
      />
      <ModalContent className="sm:max-w-lg">
        <ModalHeader>
          <ModalTitle>{t("members.invite.title")}</ModalTitle>
          <ModalDescription>{t("members.invite.description")}</ModalDescription>
        </ModalHeader>
        <ModalBody>
          <form
            method="post"
            id="invite-member-form"
            onSubmit={form.handleSubmit(onSubmit)}
          >
            {fields.map((field, index) => (
              <div
                key={field.id}
                className="my-3 flex w-full flex-col gap-2 sm:flex-row"
              >
                <Controller
                  name={`invites.${index}.email`}
                  control={form.control}
                  render={({ field, fieldState }) => (
                    <Field data-invalid={fieldState.invalid} className="w-full">
                      <FieldLabel
                        htmlFor={`invite-member-email-${index}`}
                        className={cn({ "sr-only": index > 0 })}
                      >
                        {t("email")}
                      </FieldLabel>
                      <Input
                        {...field}
                        id={`invite-member-email-${index}`}
                        type="email"
                        placeholder="jane@example.com"
                        autoComplete="email"
                        inputMode="email"
                        spellCheck={false}
                        required
                        aria-invalid={fieldState.invalid}
                        disabled={form.formState.isSubmitting}
                      />
                      {fieldState.invalid && (
                        <FieldError errors={[fieldState.error]} />
                      )}
                    </Field>
                  )}
                />

                <Controller
                  name={`invites.${index}.role`}
                  control={form.control}
                  render={({ field, fieldState }) => (
                    <Field data-invalid={fieldState.invalid} className="w-full">
                      <FieldLabel
                        htmlFor={`invite-member-role-${index}`}
                        className={cn({ "sr-only": index > 0 })}
                      >
                        {t("role")}
                      </FieldLabel>
                      <div>
                        <Select
                          items={roles}
                          onValueChange={field.onChange}
                          value={field.value}
                          disabled={form.formState.isSubmitting}
                        >
                          <SelectTrigger
                            id={`invite-member-role-${index}`}
                            aria-describedby={`invite-role-summary-${index}`}
                            className="w-full"
                            aria-invalid={fieldState.invalid}
                          >
                            <SelectValue placeholder={t("member")} />
                          </SelectTrigger>
                          <SelectContent>
                            {roles.map((role) => (
                              <SelectItem key={role.value} value={role.value}>
                                {role.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <p
                        id={`invite-role-summary-${index}`}
                        aria-live="polite"
                        className="text-muted-foreground text-sm"
                      >
                        {t(
                          `organization:roleSummary.${field.value ?? "member"}`,
                        )}
                      </p>
                      {fieldState.invalid && (
                        <FieldError errors={[fieldState.error]} />
                      )}
                    </Field>
                  )}
                />

                {fields.length > 1 && (
                  <div
                    className={cn({
                      "sm:translate-y-7": !index,
                    })}
                  >
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="gap-2"
                      disabled={form.formState.isSubmitting}
                      onClick={() => remove(index)}
                    >
                      <Icons.Trash className="size-4" />
                      <span className="sr-only"> {t("remove")}</span>
                    </Button>
                  </div>
                )}
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => append({ email: "", role: MemberRole.MEMBER })}
              className="mt-2 w-fit gap-2"
              disabled={form.formState.isSubmitting}
            >
              <Icons.Plus className="size-4" /> {t("addMore")}
            </Button>
          </form>
        </ModalBody>
        <ModalFooter className="sm:items-center sm:justify-between">
          <p className="text-muted-foreground text-sm">
            {t("members.invite.info")}
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <ModalClose
              render={<Button variant="outline">{t("cancel")}</Button>}
            />
            <Button
              type="submit"
              form="invite-member-form"
              disabled={form.formState.isSubmitting}
            >
              {form.formState.isSubmitting ? (
                <Spinner className="size-4" />
              ) : (
                t("invite")
              )}
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
