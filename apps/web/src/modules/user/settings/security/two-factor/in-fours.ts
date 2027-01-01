/** A long key in groups of four, the way authenticator apps show it. */
export const inFours = (value: string): string =>
  value.replace(/(.{4})(?=.)/g, "$1 ");
