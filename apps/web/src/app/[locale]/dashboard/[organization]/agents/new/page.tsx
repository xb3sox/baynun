import { redirect } from "next/navigation";

import { setupAddress } from "~/modules/setup/address";

/** Creating an agent moved out of the dashboard; old links still arrive. */
export default async function NewAgentPage({
  params,
  searchParams,
}: {
  params: Promise<{ organization: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const [{ organization }, query] = await Promise.all([params, searchParams]);
  return redirect(setupAddress(organization, query));
}
