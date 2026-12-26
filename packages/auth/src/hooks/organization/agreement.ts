import { APIError } from "better-auth/api";

import { hasAcceptedAgreement } from "../../lib/agreement";

/** #1031: no workspace before its creator accepts the current agreement. */
export const assertAgreementAccepted = async (userId: string) => {
  if (await hasAcceptedAgreement(userId)) return;
  throw new APIError("FORBIDDEN", {
    code: "AGREEMENT_NOT_ACCEPTED",
    message: "Accept the current agreement before creating a workspace.",
  });
};
