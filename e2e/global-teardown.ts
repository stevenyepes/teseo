import { createClient } from '@supabase/supabase-js';

import { resolveTarget } from './lib/target';
import { cleanup, loadUsers, removeUsersFile } from './lib/users';

export default async function globalTeardown() {
  const target = resolveTarget();
  const users = loadUsers();
  if (target.name === 'hosted' || process.env.TESEO_E2E_KEEP) {
    // The hosted test user stays; only its test rows go.
    if (target.name === 'hosted') await cleanup(target, users.a);
  } else if (target.secretKey) {
    // Local throwaway users: deleting them cascades to all their rows.
    const admin = createClient(target.supabaseUrl, target.secretKey, {
      auth: { persistSession: false },
    });
    for (const user of [users.a, users.b]) {
      if (user) await admin.auth.admin.deleteUser(user.id);
    }
  }
  removeUsersFile();
}
