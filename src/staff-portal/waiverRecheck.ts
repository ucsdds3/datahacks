import { useEffect } from "react";

/** How often the waiver page asks again whether the signature is on file, while it's open and waiting. */
export const WAIVER_RECHECK_MS = 25_000;

/**
 * While `waiting`, calls `recheck` when the tab is looked at again (they come
 * back from signing on DocuSign in another tab) and every WAIVER_RECHECK_MS
 * while it's showing. Stops as soon as `waiting` is false.
 */
export function useWaiverRecheck(waiting: boolean, recheck: () => void) {
  useEffect(() => {
    if (!waiting) return;
    const showing = () => document.visibilityState !== "hidden";
    const onReturn = () => { if (showing()) recheck(); };
    const timer = window.setInterval(onReturn, WAIVER_RECHECK_MS);
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [waiting, recheck]);
}
