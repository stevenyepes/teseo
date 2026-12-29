import { useStatus } from '@powersync/react';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useSession } from '@/features/account/use-session';
import { useNow } from '@/features/board/use-now';
import { formatClock, formatDay, localDay } from '@/features/derived/dates';
import { isBackendConfigured } from '@/lib/env';
import { radius, spacing, type, useColors } from '@/theme';
import { systemTimeZone } from '@/timeline/time';

import { isStale, type SyncFacts } from './status';

/** Time to connect after opening the app before saying it is not connected. */
const SETTLE_MS = 5_000;

/** What sync last did on this device, or null when it has nothing to sync with or is still connecting. */
export function useSyncFacts(): SyncFacts | null {
  const session = useSession();
  const { connected, lastSyncedAt } = useStatus();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (connected) return;
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => {
      clearTimeout(timer);
      setSettled(false);
    };
  }, [connected]);
  if (!isBackendConfigured || !session || (!connected && !settled)) return null;
  return { connected, lastSyncedMs: lastSyncedAt?.getTime() ?? null };
}

/** Says that the numbers below may be missing work, instead of letting them read as zero. */
export function SyncNotice() {
  const colors = useColors();
  const now = useNow();
  const facts = useSyncFacts();
  if (!facts || !isStale(facts, now)) return null;
  const last = facts.lastSyncedMs;
  const when =
    last === null
      ? null
      : `${formatDay(localDay(last, systemTimeZone()), { month: 'long', day: 'numeric' })}, ${formatClock(last)}`;

  return (
    <View
      testID="sync-notice"
      accessibilityLiveRegion="polite"
      style={[styles.box, { backgroundColor: colors.surface, borderColor: colors.waiting }]}>
      <Text style={[type.label, { color: colors.ink }]}>
        {when ? `Not synced since ${when}` : 'This device has not synced yet'}
      </Text>
      <Text style={[type.caption, { color: colors.ink2 }]}>
        Newer work is missing from this screen, not lost. If this stays while you are online, the sync service may be
        down.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: radius.lg, padding: spacing.md, gap: spacing.xs },
});
