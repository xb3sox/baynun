import { getDeleteLinkStatus } from "@workspace/auth/server";

import { getLiveSession } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { DeleteAccountCard } from "~/modules/user/account-links/delete-account-card";

export const generateMetadata = getMetadata({
  title: "auth:account.delete.title",
});

const DeleteAccountPage = async ({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) => {
  const [params, session] = await Promise.all([searchParams, getLiveSession()]);
  const token = typeof params.token === "string" ? params.token : undefined;

  return (
    <DeleteAccountCard
      status={await getDeleteLinkStatus({ token, userId: session?.user.id })}
      token={token}
      email={session?.user.email}
    />
  );
};

export default DeleteAccountPage;
