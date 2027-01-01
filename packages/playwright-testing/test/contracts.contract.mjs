import assert from 'node:assert/strict';
import { access, readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Server as TcpServer } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import {
  ResourceRegistry, createIdentity, createStorage, localEndpoint, reserveLoopbackPort, startProcess, waitForHttp, withResources, TEST_RUN_HEADER,
} from '@barkbyborders/playwright-testing';

test('parallel workers, retries, repeats and separate runs do not alias; raw test names stay private', () => {
  const one = createIdentity('browser', 'seed-alpha');
  const two = createIdentity('browser', 'seed-beta');
  const key = 'unlisted scenario title';
  const ids = [
    one.worker(0), one.worker(1), two.worker(0), one.test(0, key, 0), one.test(0, key, 1),
    one.test(1, key, 0), one.test(0, key, 0, 1), one.test(0, 'different test', 0), two.test(0, key, 0),
  ];
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(createIdentity('browser', 'seed-alpha').test(0, key, 0), ids[3]);
  assert.ok(ids.every(id => !id.includes('unlisted')));
  assert.notEqual(createIdentity('browser').runId, createIdentity('browser').runId);
  assert.throws(() => one.worker(-1), /isolation index/);
  assert.throws(() => createIdentity('../invalid'), /resource key/);
});

test('successful, repeated and simultaneous teardown is reverse-order and idempotent', async () => {
  const lifecycle = new ResourceRegistry('worker');
  const order = [];
  lifecycle.register('database', async () => { order.push('database'); });
  lifecycle.register('browser', () => { order.push('browser'); });
  const first = lifecycle.dispose();
  assert.equal(lifecycle.dispose(), first);
  assert.deepEqual(await first, []);
  assert.deepEqual(order, ['browser', 'database']);
  assert.throws(() => lifecycle.register('late', () => {}), /after cleanup/);
});

test('partial setup failure preserves the original error and redacts cleanup failures', async () => {
  const original = new Error('setup failed');
  const output = [];
  const order = [];
  await assert.rejects(withResources('test', async scope => {
    scope.register('first-resource', () => { order.push('first'); });
    scope.register('partial-adapter', () => {
      order.push('partial');
      throw new Error('omit this diagnostic');
    });
    throw original;
  }, async issue => { output.push(issue); throw new Error('ignored logger error'); }), error => error === original);
  assert.deepEqual(output, [{ resource: 'partial-adapter', code: 'cleanup-failed' }]);
  assert.deepEqual(order, ['partial', 'first']);
  await assert.rejects(withResources('test', async scope => {
    scope.register('bad-cleanup', () => { throw new Error('private error'); });
  }, () => {}), /^Error: Cleanup failed for 1 isolated resource\(s\)$/);
});

test('disposable paths are distinct, diagnostics allowlist fields, and credentials stay outside artifacts', async () => {
  let roots;
  await withResources('worker', async scope => {
    const [one, two] = await Promise.all([createStorage(scope, 'worker'), createStorage(scope, 'worker')]);
    roots = [one.artifactsDir, two.artifactsDir].map(dirname);
    assert.notEqual(roots[0], roots[1]);
    const auth = await one.privatePath('auth-state');
    await writeFile(auth, '{"sample":"omitted"}', { mode: 0o600 });
    await one.writeDiagnostic('summary', {
      phase: 'test', outcome: 'pass', elapsedMs: 4, cookie: 'omitted',
    });
    assert.deepEqual(await readdir(one.artifactsDir), ['summary.json']);
    assert.deepEqual(JSON.parse(await readFile(join(one.artifactsDir, 'summary.json'), 'utf8')), {
      phase: 'test', outcome: 'pass', elapsedMs: 4,
    });
    await assert.rejects(one.writeDiagnostic('summary', { phase: 'test', outcome: 'pass', elapsedMs: 4 }), /EEXIST/);
    await assert.rejects(one.privatePath('../elsewhere'), /resource key/);
    await assert.rejects(one.writeDiagnostic('different', { phase: 'storageState', outcome: 'pass', elapsedMs: 4 }), /Invalid diagnostic/);
  });
  await Promise.all(roots.map(root => assert.rejects(access(root), /ENOENT/)));
});

test('artifact output refuses a replaced directory and does not follow symlinks during cleanup', async () => {
  await withResources('test', async scope => {
    const target = await createStorage(scope, 'target');
    const source = await createStorage(scope, 'source');
    await rename(source.artifactsDir, join(dirname(source.artifactsDir), 'moved'));
    await symlink(target.artifactsDir, source.artifactsDir, 'dir');
    await assert.rejects(source.writeDiagnostic('safe', { phase: 'test', outcome: 'pass', elapsedMs: 0 }), /disposable root/);
    assert.deepEqual(await readdir(target.artifactsDir), []);
    const targetFile = await target.privatePath('target');
    await writeFile(targetFile, 'original');
    await symlink(targetFile, await source.privatePath('link'));
    await assert.rejects(source.privatePath('link'), /Invalid isolated private file/);
    assert.equal(await readFile(targetFile, 'utf8'), 'original');
  });
});

test('endpoint guard rejects aliases, credentials, wrong protocol, external addresses and no explicit test port', () => {
  assert.equal(localEndpoint('http://127.0.0.1:5001/ok').pathname, '/ok');
  assert.equal(localEndpoint('http://[::1]:5001/ok').hostname, '[::1]');
  for (const url of [
    'https://example.invalid:5001', 'http://localhost:5001', 'http://127.1:5001',
    'http://2130706433:5001', 'http://invalid:invalid@127.0.0.1:5001', 'postgres://127.0.0.1:5001',
    'http://127.0.0.1:5001?credential=private', 'http://127.0.0.1:5001/ok#private',
    'http://127.0.0.1:808', 'http://127.0.0.1', 'http://127.0.0.1:99999',
  ]) assert.throws(() => localEndpoint(url), /disposable HTTP endpoint|disposable loopback/);
});

test('port reservation is concurrent-safe; release hands off to a strict loopback bind', async () => {
  await withResources('worker', async scope => {
    const [one, two] = await Promise.all([reserveLoopbackPort(scope), reserveLoopbackPort(scope)]);
    assert.notEqual(one.port, two.port);
    assert.equal(one.release(), one.release());
    await one.release();
    const server = createServer((_req, res) => res.end('fixture'));
    scope.register('http', () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    await new Promise((resolve, reject) => server.listen(one.port, '127.0.0.1', resolve).once('error', reject));
    await waitForHttp(`http://127.0.0.1:${one.port}/ready`, { timeoutMs: 2_000 });
  });
});

test('stalled readiness times out; cancellation disposes the stack without exposing abort reasons', async () => {
  const abort = new AbortController();
  let url;
  await assert.rejects(withResources('test', async scope => {
    const lease = await reserveLoopbackPort(scope);
    await lease.release();
    url = `http://127.0.0.1:${lease.port}/wait`;
    const server = createServer(() => {});
    scope.register('hanging-http', () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    await new Promise((resolve, reject) => server.listen(lease.port, '127.0.0.1', resolve).once('error', reject));
    await assert.rejects(waitForHttp(url, { timeoutMs: 150, probeTimeoutMs: 40, intervalMs: 10 }), /timed out/);
    const waiting = waitForHttp(url, { timeoutMs: 3_000, signal: abort.signal });
    abort.abort(new Error('synthetic-private-cancellation-reason'));
    await waiting;
  }), /^Error: Isolated test readiness cancelled$/);
  await assert.rejects(fetch(url));
});

test('child starts a real local HTTP service and registry sends graceful shutdown', async () => {
  let monitored;
  let receipt;
  let exitReceipt;
  await withResources('worker', async scope => {
    const run = createIdentity('service').runId;
    const data = await createStorage(scope, 'child');
    receipt = await data.privatePath('termination');
    scope.register('termination-receipt', async () => { exitReceipt = await readFile(receipt, 'utf8'); });
    const port = await reserveLoopbackPort(scope);
    await port.release();
    monitored = startProcess(scope, 'fixture-process', {
      command: process.execPath,
      cwd: process.cwd(),
      args: ['--input-type=module', '-e', `
        import { createServer } from 'node:http';
        import { writeFileSync } from 'node:fs';
        const server = createServer((request, response) => { response.setHeader(${JSON.stringify(TEST_RUN_HEADER)}, ${JSON.stringify(run)}); response.end('example'); });
        process.on('SIGTERM', () => {
          writeFileSync(${JSON.stringify(receipt)}, 'graceful');
          server.closeAllConnections();
          server.close();
        });
        server.listen(${port.port}, '127.0.0.1');
      `],
    });
    const url = `http://127.0.0.1:${port.port}/ready`;
    await waitForHttp(url, { timeoutMs: 3_000, processStopped: monitored.stopped, expectedIdentity: run });
    const response = await fetch(url);
    assert.equal(response.headers.get('x-fixture-test-run'), run);
    assert.equal(await response.text(), 'example');
    await data.writeDiagnostic('service', { phase: 'test', outcome: 'pass', elapsedMs: 0 });
  });
  assert.equal(monitored.stopped.aborted, true);
  assert.equal(exitReceipt, 'graceful');
  await assert.rejects(access(receipt), /ENOENT/);
});

test('cleanup escalates after a child ignores the graceful deadline', async () => {
  let child;
  let url;
  await withResources('worker', async scope => {
    const port = await reserveLoopbackPort(scope);
    await port.release();
    child = startProcess(scope, 'uncooperative-fixture', {
      command: process.execPath,
      cwd: process.cwd(),
      graceMs: 120,
      args: ['--input-type=module', '-e', `
        import { createServer } from 'node:http';
        process.on('SIGTERM', () => {});
        createServer((_request, response) => { response.setHeader('x-fixture-test-run', 'forced-run'); response.end('fixture'); }).listen(${port.port}, '127.0.0.1');
      `],
    });
    url = `http://127.0.0.1:${port.port}/ready`;
    await waitForHttp(url, { timeoutMs: 3_000, processStopped: child.stopped, expectedIdentity: 'forced-run' });
  });
  assert.equal(child.stopped.aborted, true);
  await assert.rejects(fetch(url));
});

test('unstartable child cannot be mistaken for readiness', async () => {
  await withResources('test', async scope => {
    const lease = await reserveLoopbackPort(scope);
    const failed = startProcess(scope, 'missing-binary', { command: '/nonexistent-isolated-fixture', cwd: process.cwd() });
    await assert.rejects(waitForHttp(`http://127.0.0.1:${lease.port}/`, {
      timeoutMs: 2_000, processStopped: failed.stopped, expectedIdentity: 'failed-run',
    }), /stopped before readiness/);
  });
});

test('HTTP readiness refuses to follow redirects even to another service on loopback', async () => {
  let requests = 0;
  await withResources('test', async scope => {
    const [first, second] = await Promise.all([reserveLoopbackPort(scope), reserveLoopbackPort(scope)]);
    await Promise.all([first.release(), second.release()]);
    const destination = createServer((_r, res) => { requests++; res.end('must not be reached'); });
    const source = createServer((_r, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${second.port}/` });
      res.end();
    });
    for (const [server, port] of [[destination, second.port], [source, first.port]]) {
      scope.register('http', () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
      await new Promise((resolve, reject) => server.listen(port, '127.0.0.1', resolve).once('error', reject));
    }
    await assert.rejects(waitForHttp(`http://127.0.0.1:${first.port}/`, { timeoutMs: 150 }), /timed out/);
  });
  assert.equal(requests, 0);
});

test('unexpected coded port close errors reach the registry', async t => {
  const close = TcpServer.prototype.close;
  t.mock.method(TcpServer.prototype, 'close', function (callback) {
    return close.call(this, () => callback(Object.assign(new Error('private close failure'), { code: 'EIO' })));
  });
  const registry = new ResourceRegistry('test');
  const lease = await reserveLoopbackPort(registry);
  await assert.rejects(lease.release(), error => error.code === 'EIO');
  assert.deepEqual(await registry.dispose(), [{ resource: 'port', code: 'cleanup-failed' }]);
});

test('a 200 from a different fixture never satisfies a process-backed probe', async () => {
  await withResources('test', async scope => {
    const port = await reserveLoopbackPort(scope);
    await port.release();
    let identity;
    let seen = 0;
    const server = createServer((_request, response) => {
      seen++;
      if (identity !== undefined) response.setHeader(TEST_RUN_HEADER, identity);
      response.end('ok');
    });
    scope.register('fixture-http', () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    await new Promise((resolve, reject) => server.listen(port.port, '127.0.0.1', resolve).once('error', reject));
    const url = `http://127.0.0.1:${port.port}/ready`;
    const processStopped = new AbortController().signal;
    await assert.rejects(waitForHttp(url, { timeoutMs: 150, processStopped }), /opaque synthetic run identity/);
    assert.equal(seen, 0);
    await assert.rejects(waitForHttp(url, { timeoutMs: 150, processStopped, expectedIdentity: 'current-fixture' }), /timed out/);
    assert.ok(seen > 0);
    seen = 0;
    identity = 'other-fixture';
    await assert.rejects(waitForHttp(url, { timeoutMs: 150, processStopped, expectedIdentity: 'current-fixture' }), /timed out/);
    assert.ok(seen > 0);
    identity = 'current-fixture';
    await waitForHttp(url, { timeoutMs: 1_000, processStopped, expectedIdentity: identity });
  });
});

async function exerciseExitedLauncher(t, persistentDenial = false) {
  // Windows manages the direct child only; the real group fixture exercises the POSIX contract.
  if (process.platform === 'win32') return;
  const kill = process.kill;
  let forcedGroup;
  let postKillProbes = 0;
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid < 0 && signal === 'SIGKILL') forcedGroup = pid;
    if (pid === forcedGroup && signal === 0) {
      postKillProbes++;
      if (process.platform === 'darwin' && (persistentDenial || postKillProbes === 1)) {
        throw Object.assign(new Error('synthetic transient group probe denial'), { code: 'EPERM' });
      }
    }
    return kill(pid, signal);
  });
  let url;
  let marker;
  let verifiedBeforeRemoval = false;
  const unrelated = createServer((_request, response) => response.end('unrelated'));
  t.after(() => new Promise(resolve => unrelated.close(resolve)));
  await new Promise((resolve, reject) => unrelated.listen(0, '127.0.0.1', resolve).once('error', reject));
  const unrelatedUrl = `http://127.0.0.1:${unrelated.address().port}/`;
  const run = () => withResources('worker', async scope => {
    const storage = await createStorage(scope, 'descendant-store');
    marker = await storage.privatePath('state-marker');
    await writeFile(marker, 'temporary state');
    scope.register('verify-before-removal', async () => {
      await assert.rejects(fetch(url, { signal: AbortSignal.timeout(1_000) }), error => error.cause?.code === 'ECONNREFUSED');
      assert.equal(await readFile(marker, 'utf8'), 'temporary state');
      verifiedBeforeRemoval = true;
    });
    const port = await reserveLoopbackPort(scope);
    await port.release();
    const worker = `
      import { createServer } from 'node:http';
      process.on('SIGTERM', () => {});
      createServer((_req, res) => {
        res.setHeader('x-fixture-test-run', 'descendant-fixture'); res.end('descendant');
      }).listen(${port.port}, '127.0.0.1');
    `;
    const launcher = startProcess(scope, 'exiting-launcher', {
      command: process.execPath,
      cwd: process.cwd(),
      graceMs: 1_000,
      args: ['--input-type=module', '-e', `
        import { spawn } from 'node:child_process';
        spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(worker)}], { stdio: 'ignore' }).unref();
      `],
    });
    await new Promise((resolve, reject) => {
      if (launcher.stopped.aborted) { resolve(); return; }
      const timer = setTimeout(() => reject(new Error('launcher fixture did not exit')), 2_000);
      launcher.stopped.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    url = `http://127.0.0.1:${port.port}/ready`;
    await waitForHttp(url, { timeoutMs: 3_000, expectedIdentity: 'descendant-fixture' });
  });
  if (persistentDenial) {
    await assert.rejects(run, /Cleanup failed for 1 isolated resource/);
  } else {
    await run();
  }
  assert.ok(postKillProbes > (process.platform === 'darwin' ? 1 : 0),
    'must confirm the group stopped after force termination and retry a denied macOS probe');
  await assert.rejects(fetch(url, { signal: AbortSignal.timeout(1_000) }));
  assert.equal(verifiedBeforeRemoval, true);
  await assert.rejects(access(marker), /ENOENT/);
  assert.equal(await (await fetch(unrelatedUrl)).text(), 'unrelated');
}

test('whole process-group cleanup after the launcher exits', t => exerciseExitedLauncher(t));

test('retries a denied macOS process-group probe after graceful termination', {
  skip: process.platform !== 'darwin',
}, async t => {
  const kill = process.kill;
  let termGroup;
  let probes = 0;
  const terminationSignals = [];
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid < 0 && signal === 'SIGTERM') termGroup = pid;
    if (pid === termGroup && (signal === 'SIGTERM' || signal === 'SIGKILL')) terminationSignals.push(signal);
    if (pid === termGroup && signal === 0 && ++probes === 1) {
      throw Object.assign(new Error('synthetic post-TERM probe denial'), { code: 'EPERM' });
    }
    return kill(pid, signal);
  });
  const registry = new ResourceRegistry('test');
  startProcess(registry, 'graceful-descendant', {
    command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
    cwd: process.cwd(), graceMs: 1_000,
  });
  assert.deepEqual(await registry.dispose(), []);
  assert.ok(probes > 1, 'a denied probe is not proof of exit');
  assert.deepEqual(terminationSignals, ['SIGTERM'], 'a brief probe denial must not cause early escalation');
  assert.throws(() => kill(termGroup, 0), { code: 'ESRCH' });
});

test('persistent macOS post-KILL denial fails cleanup within its budget', {
  skip: process.platform !== 'darwin',
}, t => exerciseExitedLauncher(t, true));
