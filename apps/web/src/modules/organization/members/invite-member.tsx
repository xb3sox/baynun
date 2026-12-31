"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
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
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { organization } from "~/modules/organization/lib/api";

import { authErrorMessage } from "../lib/auth-error";
import { useMemberAccess } from "../lib/use-member-access";

interface InviteMemberProps {
  readonly organizationId: string;
  /** The member's role as the server read it, for the first paint. */
  readonly role: MemberRole | undefined;
}

const schema = z.object({ invites: z.array(inviteMemberSchema).min(1) });

type Invites = z.infer<typeof schema>;

const newPerson = () => ({ email: "", role: MemberRole.MEMBER });

/** Members without the right see no invite button at all. */
export const InviteMember = ({ organizationId, role }: InviteMemberProps) => {
  const access = useMemberAccess(role);
  if (!access.role || !access.can({ invitation: ["create"] })) return null;
  return (
    <InviteDialog
      organizationId={organizationId}
      roles={getAllRolesAtOrBelow(access.role)}
    />
  );
};

/**
 * "Invite members" in the Team page header; the form opens in a dialog
 * (a drawer on phones) and closes once every invitation is sent (#292).
 * Closed by a click beside it, it keeps what was typed; Cancel starts over.
 */
function InviteDialog({
  organizationId,
  roles,
}: {
  organizationId: string;
  roles: readonly MemberRole[];
}) {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const form = useForm({
    resolver: standardSchemaResolver(schema),
    defaultValues: { invites: [newPerson()] },
  });
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "invites",
  });
  const inviteMember = useMutation({
    ...organization.mutations.members.invite,
    // Said under the address it is about.
    onError: () => undefined,
  });
  const isSending = form.formState.isSubmitting;
  const invites = useWatch({ control: form.control, name: "invites" });
  const options = roles.map((role) => ({ value: role, label: t(role) }));

  const onSubmit = async ({ invites }: Invites) => {
    // One at a time: together they would all count against the member limit.
    const failed: { invite: Invites["invites"][number]; reason: string }[] = [];
    for (const invite of invites) {
      try {
        await inviteMember.mutateAsync({ ...invite, organizationId });
      } catch (error) {
        failed.push({
          invite,
          reason:
            authErrorMessage(error) ??
            t("organization:members.invite.sendError"),
        });
      }
    }

    const sent = invites.length - failed.length;
    if (sent > 0) {
      toast.add({
        title: t("organization:members.invite.success", { count: sent }),
        type: "success",
      });
    }
    void queryClient.invalidateQueries(
      organization.queries.invitations.getAll({ id: organizationId }),
    );
    if (failed.length === 0) {
      setOpen(false);
      form.reset({ invites: [newPerson()] });
      return;
    }

    // Who did not get one stays, each with the reason.
    form.reset({ invites: failed.map(({ invite }) => invite) });
    for (const [index, { reason }] of failed.entries()) {
      form.setError(`invites.${index}.email`, { message: reason });
    }
  };

  const handleRemove = (index: number) => {
    remove(index);
    // Its button is gone, so the focus moves to the address before it.
    requestAnimationFrame(() =>
      form.setFocus(`invites.${Math.max(0, index - 1)}.email`),
    );
  };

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
            {t("organization:members.inviteCta")}
          </Button>
        }
      />
      <ModalContent className="sm:max-w-lg">
        <ModalHeader>
          <ModalTitle>{t("organization:members.invite.title")}</ModalTitle>
        </ModalHeader>
        <ModalBody>
          <form
            method="post"
            id="invite-member-form"
            noValidate
            onSubmit={form.handleSubmit(onSubmit)}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-3 max-sm:gap-6">
              {fields.map((person, index) => {
                const isOnly = fields.length === 1;
                const picked = invites[index]?.role ?? person.role;
                const label = isOnly
                  ? undefined
                  : t("organization:members.invite.person", {
                      number: index + 1,
                    });
                return (
                  <div
                    key={person.id}
                    role={isOnly ? undefined : "group"}
                    aria-label={label}
                    className={cn(
                      "grid items-start gap-2",
                      // Stacked, the role's label must not cling to the address.
                      index === 0 && "max-sm:gap-y-5",
                      isOnly
                        ? "sm:grid-cols-[minmax(0,1fr)_8.5rem]"
                        : "grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_8.5rem_auto]",
                    )}
                  >
                    <Controller
                      name={`invites.${index}.email`}
                      control={form.control}
                      render={({ field, fieldState }) => (
                        <Field
                          data-invalid={fieldState.invalid}
                          className={cn({ "max-sm:col-span-2": !isOnly })}
                        >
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
                            dir="ltr"
                            placeholder="jane@example.com"
                            autoComplete="off"
                            inputMode="email"
                            autoCapitalize="none"
                            spellCheck={false}
                            maxLength={254}
                            required
                            aria-invalid={fieldState.invalid}
                            aria-describedby={
                              fieldState.invalid
                                ? `invite-member-email-${index}-error`
                                : undefined
                            }
                            disabled={isSending}
                          />
                          {fieldState.invalid ? (
                            <FieldError
                              id={`invite-member-email-${index}-error`}
                              errors={[fieldState.error]}
                            />
                          ) : null}
                        </Field>
                      )}
                    />
                    <Controller
                      name={`invites.${index}.role`}
                      control={form.control}
                      render={({ field }) => (
                        <Field>
                          <FieldLabel
                            htmlFor={`invite-member-role-${index}`}
                            className={cn({ "sr-only": index > 0 })}
                          >
                            {t("role")}
                          </FieldLabel>
                          <Select
                            items={options}
                            onValueChange={field.onChange}
                            value={field.value}
                            disabled={isSending}
                          >
                            <SelectTrigger
                              id={`invite-member-role-${index}`}
                              aria-describedby={`invite-role-summary-${field.value}`}
                              className="w-full"
                            >
                              <SelectValue placeholder={t("member")} />
                            </SelectTrigger>
                            <SelectContent>
                              {options.map((role) => (
                                <SelectItem key={role.value} value={role.value}>
                                  {role.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Field>
                      )}
                    />
                    {isOnly ? null : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        // Level with the fields, below their label.
                        className={cn("self-end", {
                          "sm:mt-6.5 sm:self-start": index === 0,
                          "sm:self-start": index > 0,
                        })}
                        disabled={isSending}
                        onClick={() => handleRemove(index)}
                        aria-label={t("organization:members.invite.removeRow", {
                          number: index + 1,
                        })}
                      >
                        <Icons.X aria-hidden />
                      </Button>
                    )}
                    {/* Said once, below the first person who gets it. */}
                    {invites.findIndex(({ role }) => role === picked) ===
                    index ? (
                      <p
                        id={`invite-role-summary-${picked}`}
                        aria-live="polite"
                        className="text-muted-foreground col-span-full text-[0.8125rem] text-pretty"
                      >
                        {t(`organization:roleSummary.${picked}`)}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => append(newPerson())}
              className="-ms-2.5 self-start"
              disabled={isSending}
            >
              <Icons.Plus aria-hidden />
              {t("organization:members.invite.addRow")}
            </Button>
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button
                type="button"
                variant="outline"
                disabled={isSending}
                onClick={() => form.reset({ invites: [newPerson()] })}
              >
                {t("cancel")}
              </Button>
            }
          />
          <Button type="submit" form="invite-member-form" disabled={isSending}>
            {isSending ? <Spinner /> : null}
            {t("organization:members.invite.submit", { count: fields.length })}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
