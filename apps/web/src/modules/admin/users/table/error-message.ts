import { authErrorMessage } from "~/modules/organization/lib/auth-error";

/** Why the server refused, to be said inside the dialog that asked. */
export function errorMessage(error: unknown, fallback: string): string | null {
  if (!error) return null;
  return (
    authErrorMessage(error) ??
    (error instanceof Error && error.message ? error.message : fallback)
  );
}
