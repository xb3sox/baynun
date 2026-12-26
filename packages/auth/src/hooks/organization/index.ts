import * as addMember from "./add-member";
import { assertAgreementAccepted } from "./agreement";
import * as createOrganization from "./create";
import * as deleteOrganization from "./delete";
import { assertRegionNotChanged, assertSignupRegion } from "./region";
import * as removeMember from "./remove-member";
import { twoFactorPolicyHooks } from "./two-factor";
import { OrganizationHooks } from "./types";

export const organization = {
  ...addMember,
  ...createOrganization,
  ...removeMember,
  ...deleteOrganization,
  ...twoFactorPolicyHooks,
  // Issue #659: one hook per name, so the region checks wrap the others.
  beforeCreateOrganization: async ({ organization, user }) => {
    assertSignupRegion(organization);
    await assertAgreementAccepted(user.id);
  },
  beforeUpdateOrganization: async (data) => {
    assertRegionNotChanged(data.organization);
    await twoFactorPolicyHooks.beforeUpdateOrganization(data);
  },
} satisfies OrganizationHooks;
