import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { errorMessage } from '@/features/io/io';
import { startVisibilityInterval } from '@/lib/visibility-interval';
import { birthdaysList, birthdaysSyncCancel, birthdaysSyncStart } from './io';
import { canFocusSync } from './model';
import type { BirthdaySnapshot } from './types';

export function useBirthdays(libraryKey: string) {
  const [snapshot, setSnapshot] = useState<BirthdaySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const sequence = useRef(0);
  const requesting = useRef(false);
  /** Timestamp of the last background (focus-driven) sync; 0 = none yet. */
  const lastFocusSync = useRef(0);
  const [starting, setStarting] = useState(false);
  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    try {
      const next = await birthdaysList();
      if (mounted.current && seq === sequence.current) { setSnapshot(next); setError(null); }
      return next;
    } catch (e) { if (mounted.current && seq === sequence.current) setError(errorMessage(e)); return null; }
  }, []);
  const sync = useCallback(async (force: boolean) => {
    if (requesting.current) return;
    requesting.current = true; if (mounted.current) setStarting(true);
    try { await birthdaysSyncStart(force); await refresh(); }
    catch (e) { if (mounted.current) setError(errorMessage(e)); }
    finally { requesting.current = false; if (mounted.current) setStarting(false); }
  }, [refresh]);
  const cancel = useCallback(async () => {
    try { await birthdaysSyncCancel(); await refresh(); }
    catch (e) { if (mounted.current) setError(errorMessage(e)); }
  }, [refresh]);
  // Captured once so the cleanup bumps the same sequence token the effect began
  // with; `exhaustive-deps` otherwise assumes `.current` is a DOM node.
  useEffect(() => { const mountedRef = mounted; const sequenceRef = sequence; mountedRef.current = true; return () => { mountedRef.current = false; sequenceRef.current++; }; }, []);
  useEffect(() => {
    let disposed = false;
    const update = () => { void refresh(); };
    // Focus and visibilitychange fire together when returning to the window.
    // Always refresh the cached snapshot, but only start a background sync once
    // per cooldown window so a failing sync is not retried on every focus.
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      void refresh();
      const now = Date.now();
      if (requesting.current || !canFocusSync(lastFocusSync.current, now)) return;
      lastFocusSync.current = now;
      void sync(false);
    };
    const subscription = listen('birthdays-updated', update);
    void subscription.then(remove => { if (disposed) remove(); }).catch(() => {});
    lastFocusSync.current = Date.now();
    void refresh(); void sync(false);
    window.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake);
    return () => {
      disposed = true; void subscription.then(remove => remove()).catch(() => {});
      window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake);
    };
  }, [libraryKey, refresh, sync]);
  useEffect(() => {
    if (!snapshot?.progress.running) return;
    // Progress ticks only matter while someone is watching; a hidden window
    // stops the 1.5s IPC loop and refreshes once when it returns.
    return startVisibilityInterval(1500, () => { void refresh(); }, { immediate: false });
  }, [snapshot?.progress.running, refresh]);
  return { snapshot, error, starting, refresh, sync, cancel };
}

export function useLocalBirthdayDay() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      const current = new Date(); setNow(current);
      const midnight = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
      timer = window.setTimeout(update, midnight.getTime() - current.getTime() + 100);
    };
    const visible = () => { if (document.visibilityState === 'visible') update(); };
    update(); window.addEventListener('focus', update); document.addEventListener('visibilitychange', visible);
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', update); document.removeEventListener('visibilitychange', visible); };
  }, []);
  return now;
}
