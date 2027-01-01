import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { hasOnlyLinuxZombies } from '../dist/linux-process-group.js';

const group = process.pid + 1000;
const mountInfo = '1 0 0:1 / /proc ro - proc proc';

async function procFixture(t, { self = process.pid, mountOptions = 'rw' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'isolated-proc-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, String(self)));
  await symlink(String(self), join(root, 'self'));
  await writeFile(join(root, 'self/mountinfo'), `${mountInfo} ${mountOptions}\n`);
  return root;
}

function processStat(pid, {
  state = 'Z', groupId = group, sessionId = group, threads = 1, started = '500',
} = {}) {
  const fields = Array(20).fill('0');
  fields[0] = state;
  fields[2] = groupId;
  fields[3] = sessionId;
  fields[17] = threads;
  fields[19] = started;
  return `${pid} (odd ) comm\n) ${fields.join(' ')}\n`;
}

async function setProcess(root, pid, options) {
  const directory = join(root, String(pid));
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'stat'), processStat(pid, options));
}

function procSnapshots(...snapshots) {
  let scans = 0;
  return {
    get scans() { return scans; },
    files: {
      readlink: async () => String(process.pid),
      readdir: async () => Object.keys(snapshots[scans++]),
      readFile: async path => path.endsWith('/mountinfo')
        ? `${mountInfo} rw\n`
        : snapshots[scans - 1][path.split('/').at(-2)],
    },
  };
}

describe('Linux process-group evidence', { skip: process.platform !== 'linux' }, () => {
  test('accepts confirmed zombies in the owned group with a live unrelated group', async t => {
    const proc = await procFixture(t);
    await setProcess(proc, group + 1);
    await setProcess(proc, group + 2);
    await setProcess(proc, group + 3, { state: 'S', groupId: group + 3, sessionId: group + 3 });
    assert.equal(await hasOnlyLinuxZombies(group, proc), true);
  });

  for (const state of ['R', 'S', 'D', 'T', 't', 'X']) {
    test(`does not accept process state ${state} as zombie evidence`, async t => {
      const proc = await procFixture(t);
      await setProcess(proc, group + 1);
      await setProcess(proc, group + 2, { state });
      assert.equal(await hasOnlyLinuxZombies(group, proc), false);
    });
  }

  test('rejects a zombie leader with additional threads or a live process in the owned session', async t => {
    const proc = await procFixture(t);
    await setProcess(proc, group + 1, { threads: 2 });
    assert.equal(await hasOnlyLinuxZombies(group, proc), false);
    await setProcess(proc, group + 1);
    await setProcess(proc, group + 2, { groupId: group + 2, state: 'S' });
    assert.equal(await hasOnlyLinuxZombies(group, proc), false);
  });

  test('treats reaped rows as absent and requires positive evidence for the target group', async t => {
    const proc = await procFixture(t);
    await mkdir(join(proc, String(group)));
    await setProcess(proc, group + 2, { groupId: group + 2, sessionId: group + 2 });
    assert.equal(await hasOnlyLinuxZombies(group, proc), false);
    await setProcess(proc, group + 1);
    assert.equal(await hasOnlyLinuxZombies(group, proc), true);
  });

  test('fails closed for malformed or unreadable stat rows even with a visible zombie', async t => {
    const proc = await procFixture(t);
    await setProcess(proc, group + 1);
    const directory = join(proc, String(group + 2));
    await mkdir(directory);
    await writeFile(join(directory, 'stat'), 'truncated row');
    assert.equal(await hasOnlyLinuxZombies(group, proc), false);
    await rm(join(directory, 'stat'));
    await mkdir(join(directory, 'stat'));
    assert.equal(await hasOnlyLinuxZombies(group, proc), false);
  });

  test('rejects procfs that could omit members or its view is in a different PID namespace', async t => {
    const restricted = await procFixture(t, { mountOptions: 'rw,hidepid=2' });
    const foreign = await procFixture(t, { self: process.pid + 1 });
    for (const proc of [restricted, foreign]) {
      await setProcess(proc, group + 1);
      assert.equal(await hasOnlyLinuxZombies(group, proc), false);
    }
  });

  for (const [name, pid, stat, expected] of [
    ['identical evidence', group + 1, {}, true],
    ['a different PID', group + 2, {}, false],
    ['a reused PID', group + 1, { started: '501' }, false],
    ['a live second sample', group + 1, { state: 'S' }, false],
  ]) {
    test(`two reads handle ${name}`, async () => {
      const first = group + 1;
      const proc = procSnapshots({ [first]: processStat(first) }, { [pid]: processStat(pid, stat) });
      assert.equal(await hasOnlyLinuxZombies(group, '/proc', proc), expected);
      assert.equal(proc.scans, 2);
    });
  }

  test('the deadline aborts an unresolved stat read', { timeout: 5_000 }, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pid = group + 1;
    const proc = procSnapshots({ [pid]: processStat(pid) });
    const reading = Promise.withResolvers();
    const blocked = Promise.withResolvers();
    const readFile = proc.files.readFile;
    proc.files.readFile = (path, { signal }) => {
      if (path.endsWith('/mountinfo')) return readFile(path);
      reading.resolve(signal);
      return blocked.promise;
    };
    const result = hasOnlyLinuxZombies(group, '/proc', proc);
    const signal = await reading.promise;
    t.mock.timers.tick(500);
    assert.equal(await result, false);
    assert.equal(signal.aborted, true);
    blocked.resolve(processStat(pid));
    await setImmediate();
    assert.equal(proc.scans, 1);
  });

  test('a blocked second enumeration shares the first read’s deadline', { timeout: 5_000 }, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pid = group + 1;
    const stat = { [pid]: processStat(pid) };
    const proc = procSnapshots(stat, stat);
    const reading = Promise.withResolvers();
    const blocked = Promise.withResolvers();
    const readdir = proc.files.readdir;
    const readFile = proc.files.readFile;
    let statReads = 0;
    proc.files.readdir = async () => {
      const entries = await readdir();
      if (proc.scans === 1) {
        t.mock.timers.tick(400);
        return entries;
      }
      reading.resolve(entries);
      return blocked.promise;
    };
    proc.files.readFile = path => {
      if (path.endsWith('/stat')) statReads++;
      return readFile(path);
    };
    const result = hasOnlyLinuxZombies(group, '/proc', proc);
    const entries = await reading.promise;
    t.mock.timers.tick(100);
    assert.equal(await result, false);
    blocked.resolve(entries);
    await setImmediate();
    assert.equal(statReads, 1);
  });
});
