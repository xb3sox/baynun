/** One column for the bar, the messages and the message box. */
export const COLUMN = "mx-auto w-full max-w-3xl px-4 sm:px-6";

/** Where the browser draws scrollbars: a thin one without a track. */
export const SCROLLBAR =
  "scrollbar-thin scrollbar-thumb-input scrollbar-track-transparent";

/**
 * Before the first message a wide, tall window holds the greeting, the
 * suggestions and the message box in its middle. Elsewhere they stand at the
 * bottom, by the thumb. The padding keeps a lower window's greeting clear of
 * the cookie card, which lies over the top of the chat.
 */
export const MIDDLE =
  "[@media(min-width:48rem)_and_(min-height:40rem)]:justify-center [@media(min-width:48rem)_and_(min-height:40rem)]:pt-[max(0px,calc(50rem-100dvh))]";
/** The greeting then takes only its own height. */
export const MIDDLE_GREETING =
  "[@media(min-width:48rem)_and_(min-height:40rem)]:flex-initial";

/** A hairline pill is still a button in the dark, where hairlines fade. */
export const PILL_EDGE = "dark:border-input/55";

/** The window's height, or the frame's when another page shows the chat. */
export const chatHeight = (isEmbedded: boolean) =>
  isEmbedded
    ? "h-full min-h-0"
    : "h-[calc(100dvh-var(--offline-height,0px))] min-h-[22rem]";
