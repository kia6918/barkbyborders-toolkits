import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

import { type ResourceRegistry, safeKey } from './lifecycle.js';

export function createIdentity(label: string, seed: string = randomUUID()) {
  const prefix = safeKey(label);
  if (!seed || seed.length > 256) throw new Error('Invalid run identity seed');
  const runId = `${prefix}-${digest(seed)}`;
  return Object.freeze({
    runId,
    worker: (parallelIndex: number) => `${runId}-w${index(parallelIndex)}`,
    test: (parallelIndex: number, testId: string, retry: number, repeat = 0) =>
      `${runId}-w${index(parallelIndex)}-t${digest(testId)}-r${index(retry)}-n${index(repeat)}`,
  });
}

function digest(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 16);
}

function index(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid isolation index');
  return value;
}

function within(parent: string, path: string): boolean {
  const rel = relative(parent, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function assertDirectory(path: string, root: string): Promise<void> {
  if (!within(root, path) || (await lstat(path)).isSymbolicLink() || (await realpath(path)) !== path) {
    throw new Error('Isolated directory moved or left the disposable root');
  }
}

export async function createStorage(registry: ResourceRegistry, key: string) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, `fixture-${safeKey(key)}-`));
  const remove = async () => {
    await assertDirectory(root, parent);
    await rm(root, { recursive: true });
  };
  try {
    registry.register('storage', remove);
  } catch (error) {
    await remove();
    throw error;
  }
  const privateDir = join(root, 'private');
  const artifactsDir = join(root, 'artifacts');
  await mkdir(privateDir, { mode: 0o700 });
  await mkdir(artifactsDir, { mode: 0o700 });

  return Object.freeze({
    async privatePath(name: string): Promise<string> {
      const leaf = safeKey(name);
      await assertDirectory(root, parent);
      await assertDirectory(privateDir, root);
      const path = join(privateDir, leaf);
      const entry = await lstat(path).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (entry?.isSymbolicLink() || (entry && !entry.isFile()))
        throw new Error('Invalid isolated private file');
      return path;
    },
    artifactsDir,
    /** Persist allowlisted facts only. Never copy Playwright storageState, traces, logs or arbitrary payloads. */
    async writeDiagnostic(name: string, info: Diagnostic): Promise<void> {
      await assertDirectory(root, parent);
      await assertDirectory(artifactsDir, root);
      const known = ['setup', 'readiness', 'test', 'cleanup'];
      const outcomes = ['pass', 'fail', 'timeout', 'cancelled'];
      const { phase, outcome, elapsedMs } = info;
      if (
        !known.includes(phase) ||
        !outcomes.includes(outcome) ||
        !Number.isSafeInteger(elapsedMs) ||
        elapsedMs < 0
      ) {
        throw new Error('Invalid diagnostic');
      }
      const data = { phase, outcome, elapsedMs };
      await writeFile(join(artifactsDir, `${safeKey(name)}.json`), JSON.stringify(data), {
        flag: 'wx',
        mode: 0o600,
      });
    },
  });
}

export type Diagnostic = Readonly<{
  phase: 'setup' | 'readiness' | 'test' | 'cleanup';
  outcome: 'pass' | 'fail' | 'timeout' | 'cancelled';
  elapsedMs: number;
}>;

/** Accept literal loopback and an explicit non-default test port; never resolves hostnames. */
export function localEndpoint(value: string): URL {
  // Check the authority before URL parsing canonicalizes aliases or discards explicit defaults.
  if (!/^https?:\/\/(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5}(?:[/?#]|$)/.test(value)) {
    throw new Error('Expected a disposable loopback HTTP endpoint with an explicit test port');
  }
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error('Invalid disposable HTTP endpoint');
  }
  if (
    !endpoint.port ||
    Number(endpoint.port) < 1024 ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error('Expected a disposable loopback HTTP endpoint without credentials or query');
  }
  return endpoint;
}
