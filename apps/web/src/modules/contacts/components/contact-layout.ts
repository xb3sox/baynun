/**
 * The contact page's grid, shared by the page and its skeleton. In the page's
 * order the details come first, as on a phone. From 1024 px they stand beside
 * the story, and the labels and WhatsApp continue the same card below them.
 */
export const CONTACT_GRID =
  "grid content-start gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_1fr] lg:gap-x-8 lg:gap-y-0 xl:grid-cols-[minmax(0,1fr)_22rem]";

export const CONTACT_PANEL = "lg:col-start-2 lg:row-start-1 lg:rounded-b-none";

export const CONTACT_MAIN =
  "@container flex min-w-0 flex-col gap-8 lg:col-start-1 lg:row-span-2 lg:row-start-1";

/** Its own top line is the hairline between the two halves of the card. */
export const CONTACT_PANEL_END =
  "lg:col-start-2 lg:row-start-2 lg:self-start lg:rounded-t-none lg:border-t-0";

/** The date picker is a button: in a form it looks like the fields around it. */
export const DATE_FIELD =
  "border-input hover:bg-card hover:text-foreground min-w-0 shadow-none active:scale-100";
