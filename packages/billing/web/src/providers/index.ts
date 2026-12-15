import { strategy } from "./stripe";

import type { SELECTED_BILLING_PROVIDER } from "./selected";

export * from "./stripe";

// Fails to compile when the re-exported strategy is not the selected provider.
strategy.provider satisfies typeof SELECTED_BILLING_PROVIDER;
