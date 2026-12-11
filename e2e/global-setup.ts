import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { repoRoot, resolveTarget } from './lib/target';
import { cleanup, prepareUsers } from './lib/users';

export default async function globalSetup() {
  const target = resolveTarget();
  const users = await prepareUsers(target);
  // A run that crashed may have left rows behind; start from a clean slate.
  await cleanup(target, users.a);

  if (!process.env.TESEO_E2E_BIN) {
    execFileSync('cargo', ['build', '--quiet'], { cwd: path.join(repoRoot, 'cli'), stdio: 'inherit' });
    process.env.TESEO_E2E_BIN = path.join(repoRoot, 'cli', 'target', 'debug', 'teseo');
  }
}
