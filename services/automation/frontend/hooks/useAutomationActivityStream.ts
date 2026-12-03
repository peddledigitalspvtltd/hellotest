import { useEffect, useRef, useState } from 'react';
import { automationActivityCursor, automationActivityIsActive, getAutomationActivity, mergeAutomationActivity, streamAutomationBuildActivity, type AutomationActivity } from '../lib/automationActivityStream';

export function useAutomationActivityStream({ activityId, enabled = true, onActivity, onUnavailable }: { activityId?: string | null; enabled?: boolean; onActivity: (activity: AutomationActivity) => void; onUnavailable?: (error: Error) => void }) {
  const callback = useRef(onActivity); callback.current = onActivity;
  const unavailableCallback = useRef(onUnavailable); unavailableCallback.current = onUnavailable;
  const [state, setState] = useState<'idle' | 'connecting' | 'streaming' | 'polling' | 'unavailable'>('idle');
  const [error, setError] = useState<Error | null>(null);
  const [resumed, setResumed] = useState(false);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || !activityId) { setState('idle'); setError(null); setResumed(false); return; }
    setError(null);
    setResumed(false);
    const controller = new AbortController(); let snapshot: AutomationActivity | null = null, cursor = 0, failures = 0, reconnecting = false;
    const unavailable = (failure: unknown) => {
      snapshot = null;
      const error = failure instanceof Error ? failure : new Error('Automation activity is no longer available.');
      setError(error); setState('unavailable'); unavailableCallback.current?.(error);
    };
    const denied = (failure: unknown) => [401, 403, 404].includes(Number((failure as {statusCode?: number; status?: number})?.statusCode || (failure as {status?: number})?.status));
    const publish = (next: AutomationActivity) => {
      if (controller.signal.aborted) return;
      cursor = automationActivityCursor(next, activityId, cursor);
      snapshot = mergeAutomationActivity(snapshot, next); callback.current(snapshot);
    };
    const wait = (ms: number) => new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); controller.signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms); controller.signal.addEventListener('abort', done, { once: true });
    });
    void (async () => {
      while (!controller.signal.aborted) {
        setState(failures ? 'polling' : 'connecting');
        try {
          const result = await streamAutomationBuildActivity(activityId, next => { if (reconnecting) setResumed(true); failures = 0; setState('streaming'); publish(next); }, controller.signal, cursor);
          if (result.complete) { setState('idle'); return; }
          reconnecting = true;
          throw new Error('The activity connection ended; refreshing its authorized snapshot.');
        } catch (error) {
          if (controller.signal.aborted) return;
          if (denied(error) || error instanceof Error && error.name === 'AbortError') { unavailable(error); return; }
          reconnecting = true; failures++; setState('polling');
          try {
            for (let pages = 0; pages < 10 && !controller.signal.aborted; pages++) {
              const current = await getAutomationActivity(activityId, controller.signal, cursor);
              if (controller.signal.aborted) return;
              publish(current);
              if (current.events_has_more) continue;
              if (!automationActivityIsActive(current)) { setState('idle'); return; }
              break;
            }
          } catch (failure) {
            if (controller.signal.aborted) return;
            if (denied(failure) || failure instanceof Error && failure.name === 'AbortError') { unavailable(failure); return; }
            // A transient dependency failure retains the last authorized view.
          }
        }
        if (!controller.signal.aborted) await wait(Math.min(15000, 1000 * 2 ** Math.min(failures, 4)));
      }
    })();
    return () => controller.abort();
  }, [activityId, enabled, connectionAttempt]);
  return { state, connected: state === 'streaming', error, resumed, reconnect: () => setConnectionAttempt(attempt => attempt + 1) };
}
