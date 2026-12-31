import { getMetadata } from "~/lib/metadata";
import { MissionView } from "~/modules/missions/components/mission-view";
import { requireMissionsAccess } from "~/modules/missions/lib/require-access";

export const generateMetadata = getMetadata({
  title: "common:missions",
  description: "dashboard:missions.description",
});

export default async function MissionPage({
  params,
}: {
  params: Promise<{ organization: string; missionId: string }>;
}) {
  const { organization, missionId } = await params;
  await requireMissionsAccess(organization);
  return <MissionView missionId={missionId} />;
}
