import { useCallback, useEffect, useState } from "react";

const WAIT_SECONDS = 60;

export interface ResendWait {
  /** Seconds before this address can be sent another email; 0 when it can. */
  readonly secondsFor: (email: string) => number;
  readonly start: (email: string) => void;
}

const normalize = (email: string) => email.trim().toLowerCase();

/**
 * The wait between two emails to one address. It lives above the form and the
 * "check your inbox" view, so going back to correct the address keeps it.
 */
export const useResendWait = (): ResendWait => {
  const [sent, setSent] = useState({ email: "", seconds: 0 });

  useEffect(() => {
    if (sent.seconds < 1) return;
    const timer = setTimeout(
      () => setSent({ ...sent, seconds: sent.seconds - 1 }),
      1000,
    );
    return () => clearTimeout(timer);
  }, [sent]);

  const secondsFor = useCallback(
    (email: string) => (normalize(email) === sent.email ? sent.seconds : 0),
    [sent],
  );
  const start = useCallback(
    (email: string) =>
      setSent({ email: normalize(email), seconds: WAIT_SECONDS }),
    [],
  );

  return { secondsFor, start };
};
