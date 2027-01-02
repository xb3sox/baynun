import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useEffect, useRef } from "react";
import { useForm } from "react-hook-form";

import {
  joinWaitlistSchema,
  WAITLIST_PLATFORMS,
} from "@workspace/api/lib/waitlist-schema";
import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { joinWaitlistAction } from "./actions";

import type { JoinWaitlistInput } from "@workspace/api/lib/waitlist-schema";

/**
 * What every waitlist form does (issue #582), whatever it looks like: checks,
 * sends the double opt-in email, says so when that fails, and keeps the focus.
 */
export const useWaitlistForm = (onSent?: () => void) => {
  const { t, i18n } = useTranslation(["common", "marketing"]);
  const form = useForm({
    resolver: standardSchemaResolver(joinWaitlistSchema),
    defaultValues: { email: "", storeUrl: "" },
  });
  const { isSubmitting, isSubmitSuccessful, submitCount } = form.formState;
  const submitRef = useRef<HTMLButtonElement>(null);
  const successRef = useRef<HTMLDivElement>(null);

  // The button is disabled while sending, then the form can be replaced:
  // both drop keyboard focus to the page. Give it back, unless it moved on.
  useEffect(() => {
    if (submitCount === 0 || isSubmitting) return;
    if (document.activeElement !== document.body) return;
    (successRef.current ?? submitRef.current)?.focus();
  }, [submitCount, isSubmitting]);

  const platforms = WAITLIST_PLATFORMS.map((value) => ({
    value,
    label: t(`marketing:waitlist.form.platforms.${value}`),
  }));

  const send = async (data: JoinWaitlistInput) => {
    // The call itself can fail too, on a server error. Without a connection
    // Next.js holds it and sends it again later (`useOffline`).
    const { error } = await joinWaitlistAction(data, i18n.language).catch(
      () => ({ error: t("error.general") }),
    );
    if (error) {
      toast.add({ title: error, type: "error" });
      throw new Error(error);
    }
    onSent?.();
  };
  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    form
      .handleSubmit(send)(event)
      .catch(() => undefined);
  };

  return {
    control: form.control,
    handleSubmit,
    isSent: isSubmitSuccessful,
    isSubmitting,
    platforms,
    submitRef,
    successRef,
  };
};
