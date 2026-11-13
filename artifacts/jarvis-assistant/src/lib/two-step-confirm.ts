import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * In-app "click again to confirm" for destructive actions. Replaces
 * window.confirm, which some embedded browsers silently block (the action
 * then never happens). The first click arms the item; a second click within
 * the timeout runs the action once; anything else disarms it.
 */
export function useTwoStepConfirm(timeoutMs = 6000) {
  const [armed, setArmed] = useState<string | null>(null);
  // The action runs from the click handler, never inside a state updater
  // (React may call updaters twice), so it can never run twice.
  const armedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => {
      armedRef.current = null;
      setArmed(null);
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [armed, timeoutMs]);

  const confirm = useCallback((key: string, action: () => void) => {
    if (armedRef.current === key) {
      armedRef.current = null;
      setArmed(null);
      action();
      return;
    }
    armedRef.current = key;
    setArmed(key);
  }, []);

  const disarm = useCallback(() => {
    armedRef.current = null;
    setArmed(null);
  }, []);

  return { armed, confirm, disarm };
}
