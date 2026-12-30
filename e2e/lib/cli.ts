import { type ChildProcess, execFileSync, type ExecFileSyncOptions, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Runs the real `teseo` binary in a sandbox: its own config file, queue and a
 * throwaway git repo, so it never touches the developer's own CLI setup.
 */
export class Cli {
  readonly home: string;
  readonly repo: string;
  readonly env: NodeJS.ProcessEnv;

  constructor(repoName: string, branch: string) {
    // Real path: git reports /private/var on macOS, not the /var symlink.
    this.home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'teseo-e2e-')));
    this.repo = path.join(this.home, repoName);
    fs.mkdirSync(this.repo);
    this.env = {
      ...process.env,
      TESEO_CONFIG: path.join(this.home, 'config.json'),
      TESEO_QUEUE: path.join(this.home, 'data', 'queue.jsonl'),
    };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: this.repo, stdio: 'ignore' });
    git('init', '-q', '-b', branch);
    git('-c', 'user.email=e2e@example.test', '-c', 'user.name=e2e', 'commit', '-q', '--allow-empty', '-m', 'init');
  }

  private static bin(): string {
    const bin = process.env.TESEO_E2E_BIN;
    if (!bin) throw new Error('TESEO_E2E_BIN is not set (global setup builds it)');
    return bin;
  }

  run(args: string[], options: { input?: string; cwd?: string } = {}): string {
    const bin = Cli.bin();
    const execOptions: ExecFileSyncOptions = {
      cwd: options.cwd ?? this.repo,
      env: this.env,
      input: options.input,
      stdio: ['pipe', 'pipe', 'pipe'],
    };
    try {
      return execFileSync(bin, args, execOptions).toString();
    } catch (error) {
      const e = error as { stdout?: Buffer; stderr?: Buffer; message: string };
      throw new Error(
        `teseo ${args.join(' ')} failed: ${e.message}\n${e.stdout ?? ''}\n${e.stderr ?? ''}`,
      );
    }
  }

  /**
   * `teseo sync`, once no other sync runs. A SessionEnd or Stop hook starts one in the
   * background, and a sync that finds it running uploads nothing and still exits 0.
   */
  sync(): string {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const out = this.run(['sync']);
      if (!out.includes('Another sync is running.')) return out;
      if (Date.now() > deadline) throw new Error('another teseo sync kept running for 20 s');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }

  /** Starts a long-running command (such as `teseo presence`) in the sandbox; the caller stops it. */
  start(args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess {
    return spawn(Cli.bin(), args, { cwd: this.repo, env: { ...this.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  }

  hook(tool: 'claude-code' | 'codex', payload: Record<string, unknown>) {
    this.run(['hook', tool], { input: JSON.stringify({ cwd: this.repo, ...payload }) });
  }

  queueLines(): string[] {
    const file = this.env.TESEO_QUEUE!;
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  }

  appendToQueue(line: string) {
    fs.appendFileSync(this.env.TESEO_QUEUE!, `${line}\n`);
  }

  dispose() {
    fs.rmSync(this.home, { recursive: true, force: true });
  }
}
