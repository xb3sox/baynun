import { getMetadata } from "~/lib/metadata";
import { MissionSetupView } from "~/modules/missions/components/setup/mission-setup";
import { requireMissionsAccess } from "~/modules/missions/lib/require-access";

export const generateMetadata = getMetadata({
  title: "dashboard:missions.new",
  description: "dashboard:missions.description",
});

export default async function NewMissionPage({
  params,
  searchParams,
}: {
  params: Promise<{ organization: string }>;
  searchParams: Promise<{ segment?: string | string[] }>;
}) {
  await requireMissionsAccess((await params).organization);
  const { segment } = await searchParams;
  return (
    <MissionSetupView
      segmentId={typeof segment === "string" ? segment : null}
    />
  );
}
