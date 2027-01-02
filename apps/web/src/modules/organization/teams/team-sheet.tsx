"use client";

import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { ComboboxSelect } from "@workspace/ui-web/combobox";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";
import { isolate } from "~/modules/common/records/format";
import { organization } from "~/modules/organization/lib/api";

import { MemberAvatar } from "../members/member-name";
import {
  membersOf,
  staffName,
  TEAM_NAME_MAX,
  useRefreshTeams,
  useTeamError,
} from "./lib";

import type { Staff, Team } from "./lib";

interface TeamSheetProps {
  readonly organizationId: string;
  /** The team on show; none closes the sheet. */
  readonly team: Team | undefined;
  readonly staff: readonly Staff[];
  readonly canManage: boolean;
  readonly onClose: () => void;
  /** Where the focus goes back to. */
  readonly finalFocus: () => HTMLElement | null;
}

/**
 * One team over the list: its name, its people and, last, deleting it. People
 * come and go at once; a changed name waits for Save. Members only read it.
 */
export function TeamSheet({
  team,
  onClose,
  finalFocus,
  ...props
}: TeamSheetProps) {
  const { t } = useTranslation("common");
  const popup = useRef<HTMLDivElement>(null);
  /** The last one stays while the sheet slides out. */
  const [shown, setShown] = useState(team);
  const [isDirty, setIsDirty] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  if (team && team !== shown) setShown(team);

  const handleLeave = () => {
    setIsAsking(false);
    setIsDirty(false);
    onClose();
  };

  return (
    <Sheet
      open={!!team}
      onOpenChange={(open) => {
        if (open) return;
        if (isDirty) setIsAsking(true);
        else onClose();
      }}
    >
      <SheetContent
        ref={popup}
        size={props.canManage ? "md" : "sm"}
        // Not in the name: most who open a team come for its people.
        initialFocus={popup}
        finalFocus={() => finalFocus() ?? true}
      >
        {shown ? (
          <TeamDetails
            key={shown.id}
            {...props}
            team={shown}
            onDirtyChange={setIsDirty}
            onDeleted={handleLeave}
          />
        ) : null}
      </SheetContent>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("ui.leaveTitle")}
        description={t("ui.leaveDescription")}
        confirmLabel={t("ui.leave")}
        cancelLabel={t("ui.keepEditing")}
        destructive
        keepOpen
        onConfirm={handleLeave}
      />
      <LeaveGuard isDirty={isDirty} />
    </Sheet>
  );
}

function TeamDetails({
  organizationId,
  team,
  staff,
  canManage,
  onDirtyChange,
  onDeleted,
}: Pick<TeamSheetProps, "organizationId" | "staff" | "canManage"> & {
  readonly team: Team;
  readonly onDirtyChange: (isDirty: boolean) => void;
  readonly onDeleted: () => void;
}) {
  const { t } = useTranslation("organization");

  if (!canManage) {
    return (
      <>
        <TeamTitle>{team.name}</TeamTitle>
        <SheetBody>
          <TeamPeople members={membersOf(team, staff)} />
        </SheetBody>
      </>
    );
  }

  return (
    <>
      <TeamTitle>{t("teams.manage")}</TeamTitle>
      <SheetBody className="gap-8 pb-6">
        <TeamName
          organizationId={organizationId}
          team={team}
          onDirtyChange={onDirtyChange}
        />
        <TeamMembers
          organizationId={organizationId}
          team={team}
          staff={staff}
        />
        <DeleteTeam
          organizationId={organizationId}
          team={team}
          onDeleted={onDeleted}
        />
      </SheetBody>
    </>
  );
}

function TeamTitle({ children }: { children: string }) {
  return (
    <SheetHeader>
      <SheetTitle className="text-base font-semibold sm:py-1">
        <bdi>{children}</bdi>
      </SheetTitle>
    </SheetHeader>
  );
}

/** Save and Cancel are there only once the name is another one. */
function TeamName({
  organizationId,
  team,
  onDirtyChange,
}: {
  organizationId: string;
  team: Team;
  onDirtyChange: (isDirty: boolean) => void;
}) {
  const { t } = useTranslation(["organization", "common"]);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const refresh = useRefreshTeams(organizationId);
  const teamError = useTeamError();
  const [draft, setDraft] = useState<string | null>(null);
  const [isMissing, setIsMissing] = useState(false);
  const rename = useMutation({
    ...organization.mutations.teams.update,
    onError: () => undefined,
    onSuccess: async () => {
      await refresh();
      change(null);
      toast.add({ title: t("teams.renamed"), type: "success" });
    },
  });
  const value = draft ?? team.name;
  const isDirty = value.trim() !== team.name;
  const error = isMissing
    ? t("teams.create.required")
    : teamError(rename.error);

  function change(next: string | null) {
    setDraft(next);
    setIsMissing(false);
    if (rename.isError) rename.reset();
    onDirtyChange(next !== null && next.trim() !== team.name);
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const name = value.trim();
        if (!isDirty || rename.isPending) return;
        if (!name) return setIsMissing(true);
        input.current?.focus();
        rename.mutate({ teamId: team.id, data: { name, organizationId } });
      }}
    >
      <Field data-invalid={!!error}>
        <FieldLabel htmlFor={id}>{t("teams.create.label")}</FieldLabel>
        <Input
          ref={input}
          id={id}
          dir="auto"
          value={value}
          maxLength={TEAM_NAME_MAX}
          autoComplete="off"
          readOnly={rename.isPending}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => change(event.target.value)}
        />
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </Field>
      {isDirty ? (
        <div className="mt-3 flex gap-2 max-sm:*:flex-1">
          <Button type="submit" disabled={rename.isPending}>
            {rename.isPending ? <Spinner /> : null}
            {t("teams.save")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={rename.isPending}
            onClick={() => {
              change(null);
              input.current?.focus();
            }}
          >
            {t("teams.cancel")}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

/** Every change shows at once and is saved behind it, one or several. */
function TeamMembers({
  organizationId,
  team,
  staff,
}: {
  organizationId: string;
  team: Team;
  staff: readonly Staff[];
}) {
  const { t } = useTranslation("organization");
  const heading = useRef<HTMLHeadingElement>(null);
  const refresh = useRefreshTeams(organizationId);
  const teamError = useTeamError();
  // One after the other: adding and removing someone must not overtake.
  const scope = { id: `team-members-${team.id}` };
  const add = useMutation({
    ...organization.mutations.teams.addMember,
    scope,
    onError: () => undefined,
  });
  const remove = useMutation({
    ...organization.mutations.teams.removeMember,
    scope,
    onError: () => undefined,
  });
  /** In or out, for the people whose last change is still on its way. */
  const [moves, setMoves] = useState<
    Readonly<Record<string, { joins: boolean }>>
  >({});
  const [said, setSaid] = useState("");
  const [error, setError] = useState<string | null>(null);

  const isIn = ({ userId }: Staff) =>
    moves[userId]?.joins ?? team.memberIds.includes(userId);
  const members = staff.filter(isIn);
  const others = staff.filter((row) => !isIn(row));

  const move = async (userId: string, joins: boolean) => {
    const wish = { joins };
    setSaid("");
    setError(null);
    setMoves((current) => ({ ...current, [userId]: wish }));
    try {
      await (joins ? add : remove).mutateAsync({
        teamId: team.id,
        userId,
        organizationId,
      });
      await refresh();
      setSaid(t(joins ? "teams.added" : "teams.removed"));
    } catch (reason) {
      setError(teamError(reason));
    } finally {
      // A newer wish for the same person stays until it is saved itself.
      setMoves((current) => {
        const { [userId]: last, ...rest } = current;
        return last === wish ? rest : current;
      });
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <TeamPeople
        ref={heading}
        members={members}
        renderEnd={(row) => (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground -me-2 max-md:-me-3 max-md:size-11"
            aria-label={t("teams.removeMember", {
              name: isolate(staffName(row)),
              team: isolate(team.name),
            })}
            onClick={() => {
              // The row goes, so the focus stays with the list.
              heading.current?.focus();
              void move(row.userId, false);
            }}
          >
            <Icons.X aria-hidden />
          </Button>
        )}
      />
      {others.length > 0 ? (
        <ComboboxSelect
          label={t("teams.addMemberLabel", { team: isolate(team.name) })}
          placeholder={t("teams.addMember")}
          searchLabel={t("members.search")}
          emptyText={t("members.noMatch")}
          value={null}
          options={others.map((row) => ({
            value: row.userId,
            label: staffName(row),
            keywords: row.email,
            icon: (
              <MemberAvatar name={staffName(row)} image={row.image} size="sm" />
            ),
          }))}
          onChange={(userId) => {
            if (!userId) return;
            // With the last one in, this field goes.
            if (others.length === 1) heading.current?.focus();
            void move(userId, true);
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {said}
      </p>
    </section>
  );
}

/** Who is in the team. */
function TeamPeople({
  ref,
  members,
  renderEnd,
}: {
  ref?: React.Ref<HTMLHeadingElement>;
  members: readonly Staff[];
  renderEnd?: (row: Staff) => React.ReactNode;
}) {
  const { t } = useTranslation("organization");
  return (
    <div className="flex flex-col gap-1">
      <h3 ref={ref} tabIndex={-1} className="text-sm font-medium outline-none">
        {t("teams.members")}
      </h3>
      {members.length > 0 ? (
        <ul className="divide-border divide-y">
          {members.map((row) => (
            <li
              key={row.userId}
              className="flex min-h-12 items-center gap-3 py-2"
            >
              <MemberAvatar name={staffName(row)} image={row.image} size="sm" />
              {/* In a box of its own, so it starts where the page starts. */}
              <div className="min-w-0 flex-1 wrap-anywhere">
                <bdi>{staffName(row)}</bdi>
              </div>
              {renderEnd?.(row)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{t("teams.noMembers")}</p>
      )}
    </div>
  );
}

function DeleteTeam({
  organizationId,
  team,
  onDeleted,
}: {
  organizationId: string;
  team: Team;
  onDeleted: () => void;
}) {
  const { t } = useTranslation("organization");
  const refresh = useRefreshTeams(organizationId);
  const teamError = useTeamError();
  const [isOpen, setIsOpen] = useState(false);
  const remove = useMutation({
    ...organization.mutations.teams.remove,
    onError: () => undefined,
    onSuccess: async () => {
      setIsOpen(false);
      onDeleted();
      await refresh();
      toast.add({ title: t("teams.deleted"), type: "success" });
    },
  });

  return (
    <div className="border-t pt-5">
      <ConfirmDialog
        open={isOpen}
        onOpenChange={(next) => {
          setIsOpen(next);
          if (!next) remove.reset();
        }}
        trigger={
          <Button
            type="button"
            variant="destructive-outline"
            className="max-sm:w-full"
          >
            {t("teams.deleteSubmit")}
          </Button>
        }
        title={t("teams.deleteTitle", { team: isolate(team.name) })}
        description={t("teams.deleteDescription")}
        confirmLabel={t("teams.deleteSubmit")}
        destructive
        keepOpen
        pending={remove.isPending}
        error={teamError(remove.error)}
        onConfirm={() => remove.mutate({ teamId: team.id, organizationId })}
      />
    </div>
  );
}
