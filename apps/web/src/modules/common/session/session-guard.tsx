"use client";

import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useEffect, useEffectEvent } from "react";

import { auth } from "~/modules/auth/lib/api";
import { forgetDrafts } from "~/modules/inbox/lib/kept-draft";
import { user } from "~/modules/user/lib/api";

import { signedOut, signInPathFromHere } from "./sign-in-path";

/** Long enough for the page to go; after it the caller hears the refusal. */
const LEAVING_MS = 10_000;

/** These end the session on purpose, and know where to go next. */
const ENDS_SESSION = new Set(
  [
    auth.mutations.signOut.mutationKey,
    user.mutations.delete.anonymous.mutationKey,
  ].map((key) => key && hashKey(key)),
);

const isRefused = (error: unknown) =>
  error instanceof Error && "status" in error && error.status === 401;

/**
 * When the server refuses a request because the session ended, goes to sign-in
 * with a way back to this page. The request is held until the page is gone, so
 * nobody reads that the connection failed. Sits above the pages that need a
 * session.
 */
export function SessionGuard() {
  const { locale } = useParams<{ locale?: string }>();
  const queryClient = useQueryClient();
  const signInPath = useEffectEvent(() => signInPathFromHere(locale));

  useEffect(() => {
    const send = window.fetch;
    signedOut.onPurpose = false;
    let isGone = false;
    /** Set once the page was told to leave; over when it had time to go. */
    let leaving: Promise<void> | null = null;
    let check: Promise<boolean> | null = null;

    const hasEnded = async () => {
      try {
        const response = await send(
          "/api/auth/get-session?disableCookieCache=true",
          { credentials: "include" },
        );
        return response.ok && !(await response.json());
      } catch {
        return false;
      }
    };
    const leave = () => {
      leaving = new Promise((resolve) => setTimeout(resolve, LEAVING_MS));
      window.location.assign(signInPath());
    };

    /** One question for all the requests that are refused together. */
    const leaveIfEnded = () => {
      check ??= hasEnded()
        .then((ended) => {
          if (ended && !signedOut.onPurpose) leave();
          return ended;
        })
        .finally(() => {
          check = null;
        });
      return check;
    };

    const guarded: typeof window.fetch = async (input, init) => {
      const response = await send(input, init);
      if (response.status !== 401 || signedOut.onPurpose || isGone) {
        return response;
      }
      const { origin, pathname } = new URL(
        input instanceof Request ? input.url : input,
        window.location.href,
      );
      if (origin !== window.location.origin || !pathname.startsWith("/api/")) {
        return response;
      }
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      // Somebody with unsaved changes may choose to stay: after that, only
      // what they do themselves leads to sign-in again.
      if (!leaving || method.toUpperCase() !== "GET") await leaveIfEnded();
      await leaving;
      return response;
    };
    window.fetch = guarded;

    // The auth client took its `fetch` before this one: hear its refusals here.
    const onRefused = (error: unknown) => {
      if (isRefused(error) && !leaving && !signedOut.onPurpose) {
        void leaveIfEnded();
      }
    };
    const stopQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "error") {
        onRefused(event.action.error);
      }
    });
    const stopMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== "updated") return;
      const { mutationKey } = event.mutation.options;
      if (mutationKey && ENDS_SESSION.has(hashKey(mutationKey))) {
        signedOut.onPurpose = event.action.type !== "error";
        if (event.action.type === "success") forgetDrafts();
      } else if (event.action.type === "error") {
        onRefused(event.action.error);
      }
    });

    return () => {
      // Another wrapper may sit on top by now: then ours stays, and is quiet.
      if (window.fetch === guarded) window.fetch = send;
      isGone = true;
      stopQueries();
      stopMutations();
    };
  }, [queryClient]);

  return null;
}
