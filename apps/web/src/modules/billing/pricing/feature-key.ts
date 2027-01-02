/** `WEBSITE_WIDGET` → `feature.websiteWidget`, its key in billing.json. */
export const featureKey = (feature: string) =>
  `feature.${feature
    .toLowerCase()
    .replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;
