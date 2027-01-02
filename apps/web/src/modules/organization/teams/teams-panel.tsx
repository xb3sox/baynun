"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { AvatarGroup, AvatarGroupCount } from "@workspace/ui-web/avatar";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";

import { isolate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { inbox, neverLoaded } from "~/modules/inbox/lib/api";

import { LoadingStatus } from "../members/loading-status";
import { MemberAvatar } from "../members/member-name";
import { LineBone } from "../members/people-table";
import { CreateTeam } from "./create-team";
import { membersOf, staffName } from "./lib";
import { TeamRouting } from "./team-routing";
import { TeamSheet } from "./team-sheet";

import type { Staff, Team } from "./lib";

const COLUMNS = "minmax(0,1fr) auto 1rem";
const FACES = 4;

/**
 * Inbox teams (issue #478): owners and admins make teams, choose who is in
 * them and which one an AI agent hands conversations to. Members only read it.
 */
export function TeamsPanel({
  organizationId,
  canManage,
}: {
  organizationId: string;
  canManage: boolean;
}) {
  const { t } = useTranslation(["organization", "common", "dashboard"]);
  const query = useQuery(inbox.queries.teams(organizationId));
  const [openId, setOpenId] = useState<string | null>(null);
  /** Kept once its sheet is closed, so the focus finds the row again. */
  const [lastId, setLastId] = useState<string | null>(null);

  if (neverLoaded(query)) {
    return (
      <LoadErrorRow
        title={t("teams.loadError")}
        retryLabel={t("dashboard:records.retry")}
        onRetry={() => query.refetch()}
      />
    );
  }
  if (!query.data) {
    return (
      <LoadingStatus>
        <TeamsSkeleton canManage={canManage} />
      </LoadingStatus>
    );
  }

  const { teams, staff, agents } = query.data;
  const handleOpen = (teamId: string) => {
    setOpenId(teamId);
    setLastId(teamId);
  };
  const create = canManage ? (
    <CreateTeam organizationId={organizationId} onCreated={handleOpen} />
  ) : null;

  return (
    <div data-teams-panel className="flex min-w-0 flex-col gap-8">
      {teams.length > 0 ? (
        <>
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
              <p className="text-muted-foreground text-pretty">
                {t("teams.description")}
              </p>
              {create}
            </div>
            <RecordList columns={COLUMNS} aria-label={t("teams.title")}>
              {teams.map((team) => (
                <TeamRow
                  key={team.id}
                  team={team}
                  members={membersOf(team, staff)}
                  canManage={canManage}
                  onOpen={() => handleOpen(team.id)}
                />
              ))}
            </RecordList>
          </section>
          <TeamRouting
            organizationId={organizationId}
            teams={teams}
            agents={agents}
            canManage={canManage}
          />
        </>
      ) : (
        <EmptyState
          icon={<Icons.UsersRound />}
          title={t("teams.empty")}
          description={t(
            canManage ? "teams.emptyAdminHint" : "teams.emptyMemberHint",
          )}
        >
          {create}
        </EmptyState>
      )}
      <TeamSheet
        organizationId={organizationId}
        team={teams.find(({ id }) => id === openId)}
        staff={staff}
        canManage={canManage}
        onClose={() => setOpenId(null)}
        finalFocus={() =>
          document.querySelector<HTMLElement>(
            `[data-team-id="${CSS.escape(lastId ?? "")}"] button`,
          ) ?? document.querySelector<HTMLElement>("[data-teams-panel] button")
        }
      />
    </div>
  );
}

/** The whole row opens the team. */
function TeamRow({
  team,
  members,
  canManage,
  onOpen,
}: {
  team: Team;
  members: readonly Staff[];
  canManage: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation("organization");
  return (
    <RecordRow data-team-id={team.id}>
      <RecordLink
        className="wrap-anywhere whitespace-normal"
        aria-label={
          canManage
            ? t("teams.manageLabel", { team: isolate(team.name) })
            : undefined
        }
        render={
          <button type="button" aria-haspopup="dialog" onClick={onOpen}>
            <bdi>{team.name}</bdi>
          </button>
        }
      />
      <RecordCell phone="below">
        {members.length > 0 ? (
          <span className="flex items-center">
            <span className="sr-only">
              {t("teams.memberCount", { count: members.length })}
            </span>
            <AvatarGroup aria-hidden>
              {members.slice(0, FACES).map((row) => (
                <MemberAvatar
                  key={row.userId}
                  name={staffName(row)}
                  image={row.image}
                  size="sm"
                  className="ring-card ring-2"
                />
              ))}
              {members.length > FACES ? (
                <AvatarGroupCount className="ring-card size-7 text-xs tabular-nums">
                  <bdi dir="ltr">+{members.length - FACES}</bdi>
                </AvatarGroupCount>
              ) : null}
            </AvatarGroup>
          </span>
        ) : (
          t("teams.noMembers")
        )}
      </RecordCell>
      <Icons.ChevronRight
        aria-hidden
        className="text-muted-foreground size-4 max-md:col-start-2 max-md:row-span-2 max-md:row-start-1 rtl:-scale-x-100"
      />
    </RecordRow>
  );
}

/** The teams while they load, in the shape of the ready list. */
export function TeamsSkeleton({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation("organization");
  return (
    <div aria-hidden className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        {/* The sentence itself holds the room: it wraps in one language only. */}
        <div className="relative text-pretty">
          <span className="invisible">{t("teams.description")}</span>
          <Bone className="absolute top-1 h-3 w-full rounded-full" />
        </div>
        {canManage ? (
          <Bone className="h-9 w-32 rounded-md max-md:h-11" />
        ) : null}
      </div>
      <RecordList columns={COLUMNS}>
        {["w-24", "w-32", "w-20"].map((width) => (
          <RecordRow key={width}>
            <LineBone width={width} />
            <div className="flex h-7 items-center gap-1 max-md:col-start-1">
              <Bone className="size-7 rounded-full" />
              <Bone className="size-7 rounded-full" />
            </div>
          </RecordRow>
        ))}
      </RecordList>
    </div>
  );
}
