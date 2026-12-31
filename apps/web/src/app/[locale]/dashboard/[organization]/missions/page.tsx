import { getMetadata } from "~/lib/metadata";
import { MissionsView } from "~/modules/missions/components/missions-view";
import { requireMissionsAccess } from "~/modules/missions/lib/require-access";

export const generateMetadata = getMetadata({
  title: "common:missions",
  description: "dashboard:missions.description",
});

export default async function MissionsPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  await requireMissionsAccess((await params).organization);
  return <MissionsView />;
}
