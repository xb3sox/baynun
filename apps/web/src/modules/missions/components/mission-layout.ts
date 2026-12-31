/**
 * The mission page's grid, shared by the page and its skeleton. On a phone it
 * reads down: what waits for a person, the results and the contacts, then the
 * setup. From 1024 px the results and the setup are one card beside the rest.
 */
export const MISSION_GRID =
  "grid content-start gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_1fr] lg:gap-x-8 lg:gap-y-0";

export const MISSION_RESULTS =
  "lg:col-start-2 lg:row-start-1 lg:rounded-b-none";

/** On a phone its parts stand in the grid itself, so one can go first. */
export const MISSION_MAIN =
  "max-lg:contents min-w-0 flex-col gap-8 lg:flex lg:col-start-1 lg:row-span-2 lg:row-start-1";

/** Nothing in the results takes the focus, so Tab still follows the page. */
export const MISSION_QUEUE = "max-lg:order-first";

export const MISSION_SETUP =
  "lg:col-start-2 lg:row-start-2 lg:self-start lg:rounded-t-none lg:border-t-0";

/** Before the first contact there are no results: the setup stands alone. */
export const MISSION_SETUP_ALONE =
  "lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start";

/** A link in a line of text: on a phone the finger gets 44px. */
export const PHONE_TOUCH =
  "max-md:relative max-md:before:absolute max-md:before:inset-x-0 max-md:before:top-1/2 max-md:before:h-11 max-md:before:-translate-y-1/2";
