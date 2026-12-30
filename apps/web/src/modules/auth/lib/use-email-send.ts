import { useMutation } from "@tanstack/react-query";

import { shownInForm, useFormProblem } from "./form-problem";
import { useResendWait } from "./use-resend-wait";

import type { FormProblem } from "./form-problem";
import type { ResendWait } from "./use-resend-wait";
import type { UseMutationOptions } from "@tanstack/react-query";

export interface EmailSend {
  readonly send: (email: string) => void;
  readonly isPending: boolean;
  readonly problem: FormProblem | null;
  readonly wait: ResendWait;
}

/** Sends one kind of email, and again to the same address after a wait. */
export const useEmailSend = <Data, Variables>(
  options: UseMutationOptions<Data, Error, Variables>,
  toVariables: (email: string) => Variables,
  onSent?: (email: string) => void,
): EmailSend => {
  const wait = useResendWait();
  const mutation = useMutation({ ...options, ...shownInForm });
  const problem = useFormProblem(mutation.error);

  return {
    send: (email) =>
      mutation.mutate(toVariables(email), {
        onSuccess: () => {
          wait.start(email);
          onSent?.(email);
        },
      }),
    isPending: mutation.isPending,
    problem,
    wait,
  };
};
