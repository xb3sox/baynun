/**
 * The text under "Keep this agent" (#1161): it offers a free account only
 * while anyone can make one.
 */
export const claimDescriptionKey = (isInviteOnly: boolean) =>
  isInviteOnly ? "demo.claim.descriptionInviteOnly" : "demo.claim.description";
