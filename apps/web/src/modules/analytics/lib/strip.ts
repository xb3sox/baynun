/**
 * Rows until there is room for five beside each other. Then the names, the
 * numbers and the lines below share three rows, so the numbers stand level
 * also when one name needs two lines.
 */
export const STRIP =
  "md:auto-cols-auto md:grid-flow-row md:divide-x-0 md:divide-y lg:auto-cols-fr lg:grid-flow-col lg:grid-rows-[auto_auto_auto] lg:divide-x lg:divide-y-0";
export const STAT =
  "md:grid md:items-baseline md:px-5 md:py-3 lg:row-span-3 lg:grid-cols-1 lg:grid-rows-subgrid lg:content-start lg:items-start lg:px-4 lg:py-4 xl:px-5 lg:[&>dd:last-child]:col-span-1";
