import { preset } from "./stripe/env";

import type { SELECTED_BILLING_PROVIDER } from "./selected";

export * from "./stripe/env";

// Fails to compile when the re-exported preset is not the selected provider.
preset.id satisfies typeof SELECTED_BILLING_PROVIDER;
