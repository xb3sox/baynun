"use client";

import { useFormStatus } from "react-dom";

import { Spinner } from "@workspace/ui-web/spinner";

import site from "~/modules/marketing/layout/site.module.css";

interface SubmitButtonProps {
  readonly children: React.ReactNode;
}

/** The button of a form that posts to the server, busy until the answer. */
export const SubmitButton = ({ children }: SubmitButtonProps) => {
  const { pending } = useFormStatus();

  return (
    <button type="submit" className={site.btn} disabled={pending}>
      {pending ? <Spinner /> : null}
      {children}
    </button>
  );
};
