// Shared by server and client files, so without "use client".

/** A single small action keeps to the title's line on a phone. */
export const ACTION_BESIDE_TITLE =
  "max-sm:[&>div]:flex-row max-sm:[&>div]:items-start max-sm:[&>div]:justify-between max-sm:[&>div>:last-child]:-mt-2 max-sm:[&>div>:last-child]:-me-3.5 max-sm:[&>div>:last-child]:shrink-0";

/**
 * A `RecordList` runs to the edges of a phone; the admin lists are cards, so
 * the ones that open a panel look the same.
 */
export const CARD_ON_PHONE =
  "max-md:mx-0 max-md:rounded-xl max-md:border-x sm:max-md:mx-0";

/** The same for its `RecordsSkeleton`. */
export const CARD_SKELETON =
  "max-md:[&>[data-slot=record-list]]:mx-0 max-md:[&>[data-slot=record-list]]:rounded-xl max-md:[&>[data-slot=record-list]]:border-x";
