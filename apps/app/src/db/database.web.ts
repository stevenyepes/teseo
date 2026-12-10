import { PowerSyncDatabase } from '@powersync/web';

import { AppSchema } from './schema';

// Worker assets are copied into public/@powersync by `npm run powersync:assets`
// (runs on postinstall). Keeping web fully static lets it be wrapped in a
// desktop shell such as Tauri later.
const WORKER = '/@powersync/worker.js';

export const db = new PowerSyncDatabase({
  schema: AppSchema,
  database: { dbFilename: 'teseo.db', worker: WORKER },
  sync: { worker: WORKER },
});
