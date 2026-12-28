/**
 * The hosting wording the owner approved with the beta agreement (#118): the
 * app is in Ireland and not in Saudi Arabia. The claim tests drop it before
 * looking for claims, so any other place still fails them.
 */
const APPROVED = [
  /hosted in (?:\*\*)?Ireland(?:\*\*)?/g,
  /not hosted in Saudi Arabia/g,
  /(?:تُ?ستضاف|يُستضاف)[^.؟\n]{0,90}?في (?:\*\*)?أيرلندا(?:\*\*)?/g,
  /ليست مستضافة في السعودية/g,
  /ليست داخل السعودية/g,
];

export const withoutApprovedHosting = (text: string) =>
  APPROVED.reduce((rest, pattern) => rest.replace(pattern, ""), text);
