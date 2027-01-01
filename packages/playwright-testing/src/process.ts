import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { localEndpoint } from './isolation.js';
import { type ResourceRegistry, safeKey } from './lifecycle.js';
import { hasOnlyLinuxZombies } from './linux-process-group.js';

function positiveMs(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) {
    throw new Error('Invalid time budget');
  }
  return value;
}

export async function reserveLoopbackPort(registry: ResourceRegistry) {
  const server = createServer((socket) => socket.destroy());
  let closed: Promise<void> | undefined;
  const release = () =>
    (closed ??= new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (!error || ('code' in error && error.code === 'ERR_SERVER_NOT_RUNNING')) resolve();
        else reject(error);
      });
    }));
  registry.register('port', release);
  await new Promise<void>((resolve, reject) => {
    server.once('error', () => reject(new Error('Could not reserve a loopback port')));
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve a loopback port');
  return Object.freeze({ port: address.port, release });
}

export type ProcessOptions = Readonly<{
  command: string;
  args?: readonly string[];
  cwd: string;
  /** Only explicitly supplied variables are forwarded. Adapters own credential-free env configuration. */
  env?: NodeJS.ProcessEnv;
  graceMs?: number;
}>;

export function startProcess(registry: ResourceRegistry, label: string, options: ProcessOptions) {
  const key = safeKey(label);
  const grace = positiveMs(options.graceMs ?? 2_000);
  const group = process.platform !== 'win32';
  const stopSignal = new AbortController();
  let child: ReturnType<typeof spawn> | undefined;
  registry.register(key, async () => {
    if (!child) return;
    const signal = (kind: NodeJS.Signals) => {
      if (group && child?.pid) {
        try {
          process.kill(-child.pid, kind);
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
        }
      } else if (!stopSignal.signal.aborted) {
        child?.kill(kind);
      }
    };
    const groupAlive = (afterSignal = false) => {
      if (!group || !child?.pid) return !stopSignal.signal.aborted;
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (error) {
        if (error instanceof Error && 'code' in error) {
          if (error.code === 'ESRCH') return false;
          // A Darwin group probe can be briefly denied while descendants exit.
          // Keep waiting within the existing budget; denial is not proof of exit.
          if (afterSignal && process.platform === 'darwin' && error.code === 'EPERM') return true;
        }
        throw error;
      }
    };
    if (!groupAlive()) return;
    const waitUntilStopped = async () => {
      const deadline = performance.now() + grace;
      while (groupAlive(true)) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) return false;
        await sleep(Math.min(remaining, 20));
      }
      return true;
    };
    signal('SIGTERM');
    if (await waitUntilStopped()) return;
    signal('SIGKILL');
    if (await waitUntilStopped()) return;
    if (
      process.platform === 'linux' &&
      child.pid &&
      ((await hasOnlyLinuxZombies(child.pid)) || !groupAlive())
    )
      return;
    throw new Error('Isolated test process group did not stop');
  });
  // Don't inherit caller env, use a shell, or serialize the command, env, stdout or stderr.
  try {
    child = spawn(options.command, [...(options.args ?? [])], {
      cwd: options.cwd,
      env: { ...options.env },
      detached: group,
      stdio: 'ignore',
      shell: false,
    });
  } catch {
    throw new Error('Could not spawn isolated test process');
  }
  const stop = () => stopSignal.abort();
  child.once('error', stop);
  child.once('exit', stop);
  return Object.freeze({ stopped: stopSignal.signal });
}

export const TEST_RUN_HEADER = 'x-fixture-test-run';

export type ReadinessOptions = Readonly<{
  timeoutMs: number;
  intervalMs?: number;
  probeTimeoutMs?: number;
  signal?: AbortSignal;
}> &
  (
    | Readonly<{ processStopped: AbortSignal; expectedIdentity: string }>
    | Readonly<{ processStopped?: undefined; expectedIdentity?: string }>
  );

export async function waitForHttp(value: string, options: ReadinessOptions): Promise<void> {
  const endpoint = localEndpoint(value);
  const expected = options.expectedIdentity;
  if (
    (options.processStopped || expected !== undefined) &&
    (typeof expected !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(expected))
  ) {
    throw new Error('Expected an opaque synthetic run identity for disposable readiness');
  }
  const timeout = AbortSignal.timeout(positiveMs(options.timeoutMs));
  const probeBudget = positiveMs(options.probeTimeoutMs ?? 1_000);
  const interval = positiveMs(options.intervalMs ?? 100);
  const signal = AbortSignal.any([
    timeout,
    ...[options.signal, options.processStopped].filter((s) => s !== undefined),
  ]);
  while (!signal.aborted) {
    try {
      const probe = AbortSignal.any([signal, AbortSignal.timeout(probeBudget)]);
      const response = await fetch(endpoint, { signal: probe, redirect: 'error' });
      void response.body?.cancel().catch(() => {});
      if (
        !signal.aborted &&
        response.ok &&
        (expected === undefined || response.headers.get(TEST_RUN_HEADER) === expected)
      )
        return;
    } catch {
      /* network errors stay private; the deadline bounds startup */
    }
    try {
      await sleep(interval, undefined, { signal });
    } catch {
      break;
    }
  }
  if (options.signal?.aborted) throw new Error('Isolated test readiness cancelled');
  if (options.processStopped?.aborted) throw new Error('Isolated test process stopped before readiness');
  throw new Error('Isolated test readiness timed out');
}
