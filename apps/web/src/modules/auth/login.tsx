import { isInviteOnlySignup } from "@workspace/auth/server";

import { LoginSteps } from "./login-steps";

type LoginFlowProps = Omit<
  React.ComponentProps<typeof LoginSteps>,
  "isInviteOnly"
>;

/** Signing in. Whether sign-up is invite-only is known on the server alone. */
export const LoginFlow = (props: LoginFlowProps) => (
  <LoginSteps {...props} isInviteOnly={isInviteOnlySignup()} />
);
