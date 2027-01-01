import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

const procFiles = { readdir, readFile, readlink };
const PROBE_BUDGET_MS = 500;

async function canInspectNamespace(
  proc: string,
  files: typeof procFiles,
  signal: AbortSignal,
): Promise<boolean> {
  const [self, mounts] = await Promise.all([
    files.readlink(join(proc, 'self')),
    files.readFile(join(proc, 'self/mountinfo'), { encoding: 'utf8', signal }),
  ]);
  signal.throwIfAborted();
  // A foreign PID namespace or restricted procfs could hide a live member.
  if (self !== String(process.pid)) return false;
  const procMounts = mounts.split('\n').filter((line) => line.split(' ', 5)[4] === '/proc');
  if (procMounts.length !== 1) return false;
  const [mount, filesystem] = procMounts[0].split(' - ');
  const [, , , root, , options] = mount.split(' ');
  const [type, , superOptions] = filesystem?.split(' ') ?? [];
  return (
    root === '/' &&
    type === 'proc' &&
    Boolean(options && superOptions) &&
    ![...options.split(','), ...superOptions.split(',')].some(
      (option) => option.startsWith('hidepid=') && option !== 'hidepid=0' && option !== 'hidepid=off',
    )
  );
}

async function readZombieGroup(
  proc: string,
  groupId: number,
  files: typeof procFiles,
  signal: AbortSignal,
): Promise<Map<string, string> | undefined> {
  const members = new Map<string, string>();
  const entries = await files.readdir(proc);
  signal.throwIfAborted();
  for (const pid of entries) {
    signal.throwIfAborted();
    if (!/^[1-9]\d*$/.test(pid)) continue;
    let stat: string;
    try {
      stat = await files.readFile(join(proc, pid, 'stat'), { encoding: 'utf8', signal });
    } catch (error) {
      // Processes may be reaped between enumeration and the read. All other read failures
      // are ambiguous, since the PID could belong to the owned group.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return undefined;
    }
    signal.throwIfAborted();
    // The parenthesized comm field can contain spaces, closing parentheses or newlines.
    const end = stat.lastIndexOf(')');
    if (!stat.startsWith(`${pid} (`) || end < pid.length + 2 || stat[end + 1] !== ' ') return undefined;
    const fields = stat
      .slice(end + 2)
      .trimEnd()
      .split(' ');
    const [state, , group, session] = fields;
    const threads = fields[17];
    const started = fields[19];
    if (
      !/^[A-Za-z]$/.test(state) ||
      !/^\d+$/.test(group) ||
      !/^\d+$/.test(session) ||
      !/^\d+$/.test(threads) ||
      !/^\d+$/.test(started)
    )
      return undefined;

    const owned = group === String(groupId);
    const inSession = session === String(groupId);
    if (!owned && !inSession) continue;
    // A detached child starts its own session. A live member in another group of that
    // session could join the owned group while we inspect it. A zombie leader with other
    // threads also cannot prove the process is dead.
    if (!inSession || state !== 'Z' || threads !== '1') return undefined;
    if (owned) members.set(pid, started);
  }
  return members;
}

/** The Linux signal-zero probe also sees unreaped zombies. Require positive, stable evidence. */
export async function hasOnlyLinuxZombies(
  groupId: number,
  proc = '/proc',
  { files = procFiles, budgetMs = PROBE_BUDGET_MS } = {},
): Promise<boolean> {
  const abort = new AbortController();
  const { signal } = abort;
  const deadline = performance.now() + budgetMs;
  let timer: NodeJS.Timeout | undefined;
  // Directory and symlink reads do not accept a signal. Race the entire inspection so even
  // a blocked read cannot hold up cleanup. The signal prevents further reads once it settles.
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(false);
    }, budgetMs);
  });
  const inspect = async () => {
    if (!(await canInspectNamespace(proc, files, signal))) return false;
    const first = await readZombieGroup(proc, groupId, files, signal);
    if (!first?.size || performance.now() >= deadline) return false;
    // Re-enumerate after the first read to catch new members and PID reuse.
    const second = await readZombieGroup(proc, groupId, files, signal);
    return (
      performance.now() < deadline &&
      second?.size === first.size &&
      [...first].every(([pid, started]) => second.get(pid) === started)
    );
  };
  try {
    return await Promise.race([inspect(), timedOut]);
  } catch {
    // Keep the ordinary failed-cleanup path on unreadable procfs without exposing raw metadata.
    return false;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}
