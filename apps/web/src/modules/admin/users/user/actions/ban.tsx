import { useMutation, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Calendar } from "@workspace/ui-web/calendar";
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
} from "@workspace/ui-web/modal";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { formatDate, isolate } from "~/modules/common/records/format";

import { errorMessage } from "../../table/error-message";

const ENDS = ["never", "day", "week", "month", "date"] as const;
type Ends = (typeof ENDS)[number];

const DAYS = { day: 1, week: 7, month: 30 } as const;
const REASON_MAX = 1000;

interface BanProps {
  readonly user: { id: string; name: string };
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export const BanUser = ({ user, open, onOpenChange }: BanProps) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const formId = useId();
  const [reason, setReason] = useState("");
  const [ends, setEnds] = useState<Ends>("never");
  const [date, setDate] = useState<Date>();
  const [time, setTime] = useState("23:59");
  const [isPast, setIsPast] = useState(false);

  const ban = useMutation({
    ...admin.mutations.users.ban,
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        admin.queries.users.get({ id: user.id }),
      );
      toast.add({ title: t("admin:users.user.ban.success"), type: "success" });
      handleOpenChange(false);
    },
  });

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setReason("");
      setEnds("never");
      setDate(undefined);
      setTime("23:59");
      setIsPast(false);
      ban.reset();
    }
    onOpenChange(next);
  };

  const secondsUntilEnd = () => {
    if (ends === "never") return undefined;
    if (ends !== "date") return DAYS[ends] * 24 * 60 * 60;
    const [hours = 23, minutes = 59] = time.split(":").map(Number);
    return dayjs(date).hour(hours).minute(minutes).diff(dayjs(), "second");
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (ban.isPending) return;
    const seconds = secondsUntilEnd();
    if ((ends === "date" && !date) || (seconds !== undefined && seconds <= 0)) {
      setIsPast(true);
      return;
    }
    ban.mutate({
      userId: user.id,
      banReason: reason.trim() || undefined,
      banExpiresIn: seconds,
    });
  };

  const options = ENDS.map((value) => ({
    value,
    label: t(`admin:users.user.ban.ends.${value}`),
  }));
  const failure = errorMessage(ban.error, t("common:error.general"));

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent>
        <ModalHeader className="max-md:items-start max-md:text-start">
          <ModalTitle>
            {t("admin:users.user.ban.title", { name: isolate(user.name) })}
          </ModalTitle>
          <ModalDescription>
            {t(
              ends === "never"
                ? "admin:users.user.ban.descriptionForever"
                : "admin:users.user.ban.description",
            )}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <form
            id={formId}
            noValidate
            onSubmit={handleSubmit}
            className="flex flex-col gap-4"
          >
            <Field>
              <div className="flex justify-between">
                <FieldLabel htmlFor={`${formId}-reason`}>
                  {t("admin:users.user.ban.reason")}
                </FieldLabel>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {reason.length}/{REASON_MAX}
                </span>
              </div>
              <Textarea
                id={`${formId}-reason`}
                dir="auto"
                // The same fill as the select below it.
                className="bg-card"
                value={reason}
                maxLength={REASON_MAX}
                onChange={(event) => setReason(event.target.value)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor={`${formId}-ends`}>
                {t("admin:users.user.ban.ends.label")}
              </FieldLabel>
              <Select
                items={options}
                value={ends}
                onValueChange={(value) => {
                  setEnds(ENDS.find((entry) => entry === value) ?? "never");
                  setIsPast(false);
                }}
              >
                <SelectTrigger id={`${formId}-ends`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            {ends === "date" && (
              <Field data-invalid={isPast}>
                <div className="flex gap-2">
                  <DatePicker
                    date={date}
                    onSelect={(next) => {
                      setDate(next);
                      setIsPast(false);
                    }}
                  />
                  <Input
                    type="time"
                    dir="ltr"
                    aria-label={t("admin:users.user.ban.ends.time")}
                    className="w-32 shrink-0"
                    value={time}
                    onChange={(event) => {
                      setTime(event.target.value);
                      setIsPast(false);
                    }}
                  />
                </div>
                {isPast && (
                  <FieldError>{t("admin:users.user.ban.ends.past")}</FieldError>
                )}
              </Field>
            )}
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
              <Button type="button" variant="outline" disabled={ban.isPending}>
                {t("common:cancel")}
              </Button>
            }
          />
          <Button
            type="submit"
            form={formId}
            variant="destructive"
            disabled={ban.isPending}
          >
            {ban.isPending && <Spinner />}
            {t("admin:users.user.ban.action")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

function DatePicker({
  date,
  onSelect,
}: {
  date: Date | undefined;
  onSelect: (date: Date | undefined) => void;
}) {
  const { t, i18n } = useTranslation("admin");
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="min-w-0 flex-1 justify-start font-normal"
          >
            <Icons.Calendar aria-hidden />
            {date
              ? formatDate(date, i18n.language)
              : t("users.user.ban.ends.pickDate")}
          </Button>
        }
      />
      <PopoverContent className="w-auto p-0">
        <Calendar
          mode="single"
          selected={date}
          onSelect={(next) => {
            onSelect(next);
            setIsOpen(false);
          }}
          disabled={(day) => dayjs(day).isBefore(dayjs().startOf("day"))}
        />
      </PopoverContent>
    </Popover>
  );
}

export const LiftBan = ({ user, open, onOpenChange }: BanProps) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();

  const unban = useMutation({
    ...admin.mutations.users.unban,
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        admin.queries.users.get({ id: user.id }),
      );
      toast.add({
        title: t("admin:users.user.unban.success"),
        type: "success",
      });
      onOpenChange(false);
    },
  });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) unban.reset();
        onOpenChange(next);
      }}
      keepOpen
      pending={unban.isPending}
      error={errorMessage(unban.error, t("common:error.general"))}
      title={t("admin:users.user.unban.title", { name: isolate(user.name) })}
      description={t("admin:users.user.unban.description")}
      confirmLabel={t("admin:users.user.unban.action")}
      onConfirm={() => unban.mutate({ userId: user.id })}
    />
  );
};
