import type { MissionErrors } from "../../lib/missions";
import type { MissionSetupState } from "./use-mission-setup";
import type { pathsConfig } from "~/config/paths";

type OrganizationPaths = ReturnType<typeof pathsConfig.dashboard.organization>;

export interface StepProps {
  setup: MissionSetupState;
  /** The sentence under a field, when its answer cannot stay. */
  errorOf: (field: keyof MissionErrors) => string | undefined;
  organizationId: string;
  paths: OrganizationPaths;
}
