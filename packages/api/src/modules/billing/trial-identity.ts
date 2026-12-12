import { createHmac, hkdfSync } from "node:crypto";

import { eq } from "@workspace/db";
import { organization, trialRedemption } from "@workspace/db/schema";

import { env } from "../../env";

import type { AuditTx } from "../audit/service";

/**
 * One free trial per store (#669, #686): a Salla merchant, a Zid store, a
 * WhatsApp phone number id or its verified E.164 number, a Shopify shop
 * domain, a Meta Page id or its Instagram account id. Kept as an HMAC
 * under a key of its own (HKDF from BETTER_AUTH_SECRET), so the table does
 * not reveal the ids; rotating that secret forgets earlier redemptions.
 */
export interface TrialIdentity {
  kind:
    | "salla"
    | "zid"
    | "whatsapp"
    | "whatsapp_phone"
    | "shopify"
    | "meta_page"
    | "meta_instagram";
  id: string;
}

const KEY_SALT = "wasil-trial-identity";
const KEY_INFO = "wasil-trial-identity-v1";

let identityKey: Buffer | null = null;

const getIdentityKey = () => {
  identityKey ??= Buffer.from(
    hkdfSync("sha256", env.BETTER_AUTH_SECRET, KEY_SALT, KEY_INFO, 32),
  );
  return identityKey;
};

export const hashTrialIdentity = ({ kind, id }: TrialIdentity) =>
  createHmac("sha256", getIdentityKey()).update(`${kind}:${id}`).digest("hex");

/**
 * Keys the workspace's trial on the stores it connects: the first workspace
 * with a trial to connect one redeems it for good; any other workspace
 * connecting it ends its running trial now, so a new email does not get a
 * second trial for the same store. A workspace that never had a trial
 * records nothing. Run it in the connect transaction. Returns whether a
 * running trial was ended.
 */
export const claimTrialIdentities = async (
  tx: AuditTx,
  workspaceId: string,
  identities: TrialIdentity[],
  now = new Date(),
): Promise<boolean> => {
  if (identities.length === 0) return false;
  const [workspace] = await tx
    .select({ trialEndsAt: organization.trialEndsAt })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    // Not FOR UPDATE: a takeover's audit event in another workspace holds
    // that workspace's row FOR KEY SHARE, which this must not wait on.
    .for("no key update")
    .limit(1);
  if (!workspace?.trialEndsAt) return false;

  let isRedeemedElsewhere = false;
  for (const identity of identities) {
    const identityHash = hashTrialIdentity(identity);
    const [claimed] = await tx
      .insert(trialRedemption)
      .values({ identityHash, workspaceId, redeemedAt: now })
      .onConflictDoNothing()
      .returning({ identityHash: trialRedemption.identityHash });
    if (claimed) continue;
    const [redeemed] = await tx
      .select({ workspaceId: trialRedemption.workspaceId })
      .from(trialRedemption)
      .where(eq(trialRedemption.identityHash, identityHash))
      .limit(1);
    if (redeemed?.workspaceId !== workspaceId) isRedeemedElsewhere = true;
  }
  if (!isRedeemedElsewhere) return false;
  if (workspace.trialEndsAt.getTime() <= now.getTime()) return false;

  await tx
    .update(organization)
    .set({ trialEndsAt: now })
    .where(eq(organization.id, workspaceId));
  return true;
};

/** One store identity's claim; see `claimTrialIdentities`. */
export const claimTrialIdentity = (
  tx: AuditTx,
  workspaceId: string,
  identity: TrialIdentity,
  now = new Date(),
) => claimTrialIdentities(tx, workspaceId, [identity], now);
