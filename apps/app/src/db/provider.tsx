import { PowerSyncContext } from '@powersync/react';
import { type ReactNode, useEffect } from 'react';

import { isBackendConfigured } from '@/lib/env';
import { supabase } from '@/lib/supabase';

import { SupabaseConnector } from './connector';
import { db } from './database';

const connector = new SupabaseConnector();

/**
 * Opens the local database and connects sync whenever a user is signed in.
 * Without backend config the app still works fully offline.
 */
export function DatabaseProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    db.init();
    if (!isBackendConfigured) return;

    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) {
        db.connect(connector);
      } else {
        db.disconnect();
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  return <PowerSyncContext.Provider value={db}>{children}</PowerSyncContext.Provider>;
}
