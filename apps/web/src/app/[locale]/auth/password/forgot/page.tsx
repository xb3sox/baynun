import { getMetadata } from "~/lib/metadata";
import { ForgotPassword } from "~/modules/auth/form/password/forgot";

export const generateMetadata = getMetadata({
  title: "auth:account.password.forgot.title",
});

const ForgotPasswordPage = () => <ForgotPassword />;

export default ForgotPasswordPage;
