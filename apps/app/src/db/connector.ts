import {
  type AbstractPowerSyncDatabase,
  type PowerSyncBackendConnector,
  type PowerSyncCredentials,
  UpdateType,
} from '@powersync/common';

import { env } from '@/lib/env';
import { supabase } from '@/lib/supabase';

import { isPermanentUploadError } from './upload-errors';

/**
 * Connects the local PowerSync database to Supabase:
 * - downloads: PowerSync streams rows the signed-in user may see (sync rules)
 * - uploads: local writes are replayed against Supabase (RLS enforces ownership)
 */
export class SupabaseConnector implements PowerSyncBackendConnector {
  async fetchCredentials(): Promise<PowerSyncCredentials | null> {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (!data.session) return null;

    return {
      endpoint: env.powersyncUrl,
      token: data.session.access_token,
    };
  }

  async uploadData(database: AbstractPowerSyncDatabase): Promise<void> {
    const transaction = await database.getNextCrudTransaction();
    if (!transaction) return;

    // Rows created offline before sign-in have no owner yet; claim them.
    const { data } = await supabase.auth.getUser();
    const ownerId = data.user?.id;

    for (const op of transaction.crud) {
      const table = supabase.from(op.table);
      const result =
        op.op === UpdateType.PUT
          ? await table.upsert({ ...op.opData, owner_id: op.opData?.owner_id ?? ownerId, id: op.id })
          : op.op === UpdateType.PATCH
            ? await table.update(op.opData ?? {}).eq('id', op.id)
            : await table.delete().eq('id', op.id);

      if (result.error) {
        if (isPermanentUploadError({ code: result.error.code, status: result.status })) {
          // It would fail the same way forever and block every later write. Skip it;
          // the server's row, if any, syncs down and replaces the local one.
          console.warn(`Discarded upload ${op.op} ${op.table}/${op.id}: ${result.error.code}`);
          continue;
        }
        // Throwing makes PowerSync retry the whole transaction later.
        throw result.error;
      }
    }

    await transaction.complete();
  }
}
