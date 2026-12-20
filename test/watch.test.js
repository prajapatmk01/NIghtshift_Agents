import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watch, watchSummary } from '../src/watch.js';
import { createStateStore, readJson } from '../src/store.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-watch-'));
  const config = { runsDir: path.join(dir, 'runs') };
  fs.mkdirSync(config.runsDir, { recursive: true });
  let clock = new Date('2026-12-21T22:00:00Z').getTime();
  const logs = [];
  return {
    config,
    logs,
    now: () => new Date(clock),
    sleep: async (ms) => { clock += ms; },
    advance: (ms) => { clock += ms; },
    log: (step, message) => logs.push(`${step}: ${message}`)
  };
}

/** An execute that records a fake result into the state, like a real cycle would. */
function cycleExecute(config, { results = () => ({ scout: { issue: { key: 'X' } }, supply: { pkg: { name: 'p' } }, closer: { ready: true, final: { pr: { number: 7 } } } }), statuses = [] } = {}) {
  const state = createStateStore(config.runsDir);
  const calls = [];
  const execute = async (mode) => {
    calls.push(mode);
    state.reset(`run-${calls.length}`, 'x');
    for (const [k, v] of Object.entries(results(calls.length))) state.setResult(k, v);
    return { status: statuses.shift() ?? 'succeeded' };
  };
  return { execute, calls };
}

test('runs one cycle per interval across the window and writes heartbeats between them', async () => {
  const t = setup();
  const { execute, calls } = cycleExecute(t.config);
  const win = await watch({ config: t.config, execute, log: t.log, hours: 2, intervalMin: 40, now: t.now, sleep: t.sleep });
  assert.equal(calls.length, 3); // at 0, 40 and 80 minutes; the next would start at 120, the deadline
  assert.deepEqual(calls, ['auto', 'auto', 'auto']);
  assert.equal(win.stopReason, 'window ended');
  assert.equal(win.cycles.length, 3);
  assert.ok(t.logs.filter((l) => /watch: alive/.test(l)).length >= 6, 'heartbeats between cycles');
  assert.equal(win.cycles[0].pr, 7);
  assert.ok(fs.existsSync(path.join(t.config.runsDir, 'watch-summary.md')));
});

test('stops early when a cycle finds nothing left to fix, only if asked to', async () => {
  const t = setup();
  const { execute, calls } = cycleExecute(t.config, { results: (n) => (n === 1 ? { scout: { issue: { key: 'X' } } } : { scout: { issue: null }, supply: { pkg: null } }) });
  const win = await watch({ config: t.config, execute, log: t.log, hours: 6, intervalMin: 40, now: t.now, sleep: t.sleep, stopWhenIdle: true });
  assert.equal(calls.length, 2);
  assert.equal(win.stopReason, 'nothing left to fix');
});

test('by default an idle cycle does not end the window: the run lasts the whole time', async () => {
  const t = setup();
  const { execute, calls } = cycleExecute(t.config, { results: (n) => (n === 1 ? { scout: { issue: { key: 'X' } } } : { scout: { issue: null }, supply: { pkg: null } }) });
  const win = await watch({ config: t.config, execute, log: t.log, hours: 2, intervalMin: 40, now: t.now, sleep: t.sleep });
  assert.equal(calls.length, 3);
  assert.equal(win.stopReason, 'window ended');
  assert.ok(new Date(win.finishedAt) - new Date(win.startedAt) >= 2 * 60 * 60 * 1000, 'the window ran its full length');
  assert.match(t.logs.join('\n'), /staying alive until the window ends/);
});

test('a failed or throwing cycle is logged and the next interval tries again', async () => {
  const t = setup();
  const state = createStateStore(t.config.runsDir);
  let n = 0;
  const execute = async () => {
    n += 1;
    state.reset(`r${n}`, 'x');
    state.setResult('scout', { issue: { key: 'K' } });
    if (n === 1) throw new Error('network down');
    return { status: n === 2 ? 'failed' : 'succeeded' };
  };
  const win = await watch({ config: t.config, execute, log: t.log, hours: 2, intervalMin: 40, now: t.now, sleep: t.sleep });
  assert.deepEqual(win.cycles.map((c) => c.status), ['error', 'failed', 'succeeded']);
  assert.match(t.logs.join('\n'), /error: cycle 1 threw: network down/);
});

test('a restarted watcher continues the same window instead of starting a new one', async () => {
  const t = setup();
  const { execute } = cycleExecute(t.config);
  await watch({ config: t.config, execute, log: t.log, hours: 6, intervalMin: 40, now: t.now, sleep: t.sleep, maxCycles: 1 });
  const first = readJson(path.join(t.config.runsDir, 'watch.json'));
  assert.equal(first.stopReason, 'cycle limit reached');
  // A kill leaves a window without finishedAt; simulate it and restart.
  fs.writeFileSync(path.join(t.config.runsDir, 'watch.json'), JSON.stringify({ ...first, finishedAt: undefined, stopReason: undefined }));
  const second = await watch({ config: t.config, execute, log: t.log, now: t.now, sleep: t.sleep, maxCycles: 2 });
  assert.equal(second.startedAt, first.startedAt);
  assert.equal(second.cycles.length, 2);
  assert.match(t.logs.join('\n'), /continuing the window that started/);
});

test('the summary table lists every cycle with its pull request', () => {
  const text = watchSummary({
    startedAt: '2026-12-21T22:00:00.000Z', finishedAt: '2026-12-22T04:00:00.000Z', stopReason: 'window ended',
    cycles: [{ n: 1, startedAt: 'a', endedAt: 'b', status: 'succeeded', pr: 9, ready: false }, { n: 2, startedAt: 'c', endedAt: 'd', status: 'error', error: 'boom', nothingToDo: false }]
  });
  assert.match(text, /\(360 minutes\)/);
  assert.match(text, /\| 1 \| a \| b \| succeeded \| #9 draft \|/);
  assert.match(text, /error \(boom\)/);
});
