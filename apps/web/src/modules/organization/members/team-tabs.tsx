"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { parseAsStringLiteral, useQueryState } from "nuqs";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { Bone, HeaderSkeleton } from "~/modules/common/states/skeletons";

import { InvitationsDataTable } from "../invitations/data-table/invitations-data-table";
import { firstMembers, pendingInvitations } from "../lib/team-lists";
import { TEAM_TABS, teamTabOf } from "../lib/team-tab";
import { useMemberAccess } from "../lib/use-member-access";
import {
  AvailabilityPanel,
  AvailabilitySkeleton,
} from "../teams/availability-panel";
import { TeamsPanel, TeamsSkeleton } from "../teams/teams-panel";
import { MembersDataTable } from "./data-table/members-data-table";
import { LoadingStatus } from "./loading-status";
import { PeopleSkeleton, UNDER_TABS } from "./people-table";

import type { TeamTab } from "../lib/team-tab";
import type { MemberRole } from "@workspace/auth";

/** Each section has its own address, so a link or Back leads to it. */
const tabParser = parseAsStringLiteral(TEAM_TABS).withOptions({
  history: "push",
});

type Counts = Partial<Record<TeamTab, number>>;

/** On a phone its line runs from edge to edge, like the lists below it. */
const TAB_ROW =
  "w-full gap-0 max-sm:justify-between max-md:-mx-4 max-md:w-auto max-md:px-4 sm:gap-6 sm:max-md:-mx-6 sm:max-md:px-6";

/** The four sections of Settings → Team, as far as this member may see them. */
export function TeamTabs({
  organizationId,
  role,
  firstCounts,
}: {
  readonly organizationId: string;
  /** The member's role as the server read it, for the first paint. */
  readonly role: MemberRole | undefined;
  /** How many the server found, until the lists have loaded. */
  readonly firstCounts: Counts;
}) {
  const { t } = useTranslation(["organization", "common"]);
  const access = useMemberAccess(role);
  const [named, setNamed] = useQueryState("tab", tabParser);

  const canInvite = access.can({ invitation: ["create"] });
  const canManageTeams = access.can({ team: ["create"] });
  const tab = teamTabOf(named, canInvite);
  const { data: members } = useQuery(firstMembers(organizationId));
  const { data: invitations } = useQuery({
    ...pendingInvitations(organizationId),
    enabled: canInvite,
  });

  if (access.isLoading) {
    return (
      <LoadingStatus>
        <TabsSkeleton tab={tab} counts={firstCounts} canManage />
      </LoadingStatus>
    );
  }

  const labels: Record<TeamTab, string> = {
    members: t("members.title"),
    invitations: t("invitations.title"),
    teams: t("teams.title"),
    availability: t("members.tabs.availability"),
  };
  const counts: Counts = {
    members: members?.total ?? firstCounts.members,
    invitations: invitations?.total ?? firstCounts.invitations,
  };

  return (
    <Tabs
      value={tab}
      onValueChange={(next: TeamTab) =>
        void setNamed(next === "members" ? null : next)
      }
      className="w-full min-w-0 gap-4"
    >
      <TabsList
        variant="line"
        aria-label={t("common:team")}
        className={cn(
          TAB_ROW,
          // With large text the row scrolls in itself, not the page.
          "no-scrollbar overflow-x-auto group-data-horizontal/tabs:max-md:h-11 max-sm:gap-2 sm:justify-start",
        )}
      >
        {TEAM_TABS.map((id) =>
          id === "invitations" && !canInvite ? null : (
            <TabsTrigger
              key={id}
              value={id}
              className="group-data-[variant=line]/tabs-list:h-full group-data-[variant=line]/tabs-list:flex-none group-data-[variant=line]/tabs-list:px-0 group-data-[variant=line]/tabs-list:hover:bg-transparent focus-visible:-outline-offset-2 max-sm:before:absolute max-sm:before:-inset-x-1 max-sm:before:inset-y-0"
            >
              {labels[id]}
              {counts[id] ? (
                <span className="text-muted-foreground font-normal tabular-nums max-[374px]:hidden">
                  {counts[id]}
                </span>
              ) : null}
            </TabsTrigger>
          ),
        )}
      </TabsList>

      <TabsContent value="members">
        <MembersDataTable
          organizationId={organizationId}
          access={access}
          total={counts.members}
        />
      </TabsContent>
      {canInvite ? (
        <TabsContent value="invitations">
          <InvitationsDataTable
            organizationId={organizationId}
            access={access}
            total={counts.invitations}
          />
        </TabsContent>
      ) : null}
      <TabsContent value="teams">
        <TeamsPanel
          organizationId={organizationId}
          canManage={canManageTeams}
        />
      </TabsContent>
      <TabsContent value="availability">
        <AvailabilityPanel
          organizationId={organizationId}
          canManage={canManageTeams}
          total={counts.members}
        />
      </TabsContent>
    </Tabs>
  );
}

/** The page while it loads, in the shape of the tab its address names. */
export function TeamLoading() {
  const access = useMemberAccess(undefined);
  // Until the role is known, most who open this page may change it.
  const canInvite = access.isLoading || access.can({ invitation: ["create"] });
  return (
    <LoadingStatus>
      <div className="mb-2">
        <HeaderSkeleton action={canInvite} description={!canInvite} />
      </div>
      <TabsSkeleton
        tab={teamTabOf(useSearchParams().get("tab"), canInvite)}
        canManage={canInvite}
      />
    </LoadingStatus>
  );
}

const TAB_WIDTHS = {
  members: "w-15",
  invitations: "w-18",
  teams: "w-11",
  availability: "w-19",
} as const satisfies Record<TeamTab, string>;

function TabsSkeleton({
  tab,
  counts = {},
  canManage,
}: {
  tab: TeamTab;
  counts?: Counts;
  canManage: boolean;
}) {
  return (
    <>
      <div
        aria-hidden
        className={cn(TAB_ROW, "flex h-10 items-center border-b max-md:h-11")}
      >
        {TEAM_TABS.map((id) =>
          id === "invitations" && !canManage ? null : (
            <Bone key={id} className={`h-3 rounded-full ${TAB_WIDTHS[id]}`} />
          ),
        )}
      </div>
      {tab === "members" || tab === "invitations" ? (
        <div className={UNDER_TABS}>
          <PeopleSkeleton avatar={tab === "members"} total={counts[tab]} />
        </div>
      ) : null}
      {tab === "teams" ? <TeamsSkeleton canManage={canManage} /> : null}
      {tab === "availability" ? (
        <AvailabilitySkeleton total={counts.members} isEditable={canManage} />
      ) : null}
    </>
  );
}
