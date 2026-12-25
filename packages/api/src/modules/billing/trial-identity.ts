import { createHmac, hkdfSync } from "node:crypto";

import { fillSeatIdentity } from "@workspace/billing-web/server";
import { eq } from "@workspace/db";
import {
  organization,
  storeIdentity,
  trialRedemption,
} from "@workspace/db/schema";

import { env } from "../../env";
import { acquireWorkspaceAuditLock } from "../audit/service";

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

const KEY_SALT = "baynun-trial-identity";
const KEY_INFO = "baynun-trial-identity-v1";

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
 * The kinds that prove a store for a Founding-50 seat (#689): a store or
 * shop the workspace connected by OAuth (Salla, Zid, Shopify) or a live
 * WhatsApp Business number Meta confirmed. A Facebook Page or Instagram
 * account keys trials (#686) but is not a store and costs nothing to
 * create, so it does not let a business claim another seat.
 */
const SEAT_IDENTITY_KINDS: ReadonlySet<TrialIdentity["kind"]> = new Set<
  TrialIdentity["kind"]
>(["salla", "zid", "shopify", "whatsapp", "whatsapp_phone"]);

/**
 * Records the store identities the workspace proved it controls (#689).
 * Every caller of `claimTrialIdentities` passes only verified ones; those
 * of a `SEAT_IDENTITY_KINDS` kind are kept, and a Founding-50 seat is
 * claimed with one of them, or already granted gets it. Touches no trial: returns how many were new.
 */
export const recordStoreIdentities = async (
  tx: AuditTx,
  workspaceId: string,
  identities: TrialIdentity[],
  now = new Date(),
): Promise<number> => {
  const stores = identities.filter((identity) =>
    SEAT_IDENTITY_KINDS.has(identity.kind),
  );
  if (stores.length === 0) return 0;
  const inserted = await tx
    .insert(storeIdentity)
    .values(
      stores.map((identity) => ({
        workspaceId,
        identityHash: hashTrialIdentity(identity),
        verifiedAt: now,
      })),
    )
    .onConflictDoNothing()
    .returning({ identityHash: storeIdentity.identityHash });
  // A seat granted before the store connected has none yet (#1033).
  await fillSeatIdentity(tx, workspaceId);
  return inserted.length;
};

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
  // The caller audits this workspace next: its audit chain before its row,
  // the audit lock order (#736). A connect that audits several workspaces
  // takes all their chains, sorted, before this claim, so this is a no-op.
  await acquireWorkspaceAuditLock(tx, workspaceId);
  await recordStoreIdentities(tx, workspaceId, identities, now);
  const [workspace] = await tx
    .select({ trialEndsAt: organization.trialEndsAt })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    // FOR NO KEY UPDATE (the update below changes no key): unlike FOR
    // UPDATE, it does not wait on the FOR KEY SHARE an audit event in this
    // workspace holds on the row. Claims of one workspace still wait on
    // each other. It orders nothing across workspaces: a takeover's
    // connect locks the rows and audit chains it touches, sorted (#692).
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
