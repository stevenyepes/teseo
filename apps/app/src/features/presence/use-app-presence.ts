import { useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { db } from '@/db/database';
import { useSession } from '@/features/account/use-session';

import { PresenceTracker, type PresenceWriter } from './tracker';

/** Foreground: `AppState` `active` on native, a visible document on web. */
function useForeground(): boolean {
  const [foreground, setForeground] = useState(readForeground);

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (typeof document === 'undefined') return;
      const onChange = () => setForeground(readForeground());
      document.addEventListener('visibilitychange', onChange);
      return () => document.removeEventListener('visibilitychange', onChange);
    }
    const subscription = AppState.addEventListener('change', (state) =>
      setForeground(state === 'active'),
    );
    return () => subscription.remove();
  }, []);

  return foreground;
}

function readForeground(): boolean {
  if (Platform.OS === 'web') {
    return typeof document !== 'undefined' && document.visibilityState === 'visible';
  }
  return AppState.currentState === 'active';
}

function writerFor(ownerId: string): PresenceWriter {
  return {
    async start(startedAt) {
      // PowerSync tables are views, which do not support RETURNING.
      const { id } = await db.get<{ id: string }>('SELECT uuid() AS id');
      await db.execute(
        `INSERT INTO presence_intervals (id, owner_id, machine_id, source, state, started_at, ended_at)
         VALUES (?, ?, NULL, 'app', 'active', ?, ?)`,
        [id, ownerId, startedAt, startedAt],
      );
      return id;
    },
    async extend(id, endedAt) {
      await db.execute(`UPDATE presence_intervals SET ended_at = ? WHERE id = ?`, [endedAt, id]);
    },
  };
}

/**
 * Records app presence (`source = 'app'`) while the app is in the foreground and a user
 * is signed in. Mounted once in the root layout.
 */
export function useAppPresence() {
  const userId = useSession()?.user.id ?? null;
  const foreground = useForeground();
  const foregroundRef = useRef(foreground);
  const trackerRef = useRef<PresenceTracker | null>(null);

  useEffect(() => {
    if (!userId) return;
    const tracker = new PresenceTracker(writerFor(userId));
    trackerRef.current = tracker;
    tracker.setForeground(foregroundRef.current);
    return () => {
      tracker.stop();
      trackerRef.current = null;
    };
  }, [userId]);

  useEffect(() => {
    foregroundRef.current = foreground;
    trackerRef.current?.setForeground(foreground);
  }, [foreground]);
}
