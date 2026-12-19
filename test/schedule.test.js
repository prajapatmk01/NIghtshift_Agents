import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tick, epochToIso } from '../src/schedule.js';
import { writeJsonAtomic, readJson } from '../src/store.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function setup(lastRunAt = '2026-12-18T20:30:00.000Z') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-sched-'));
  const config = { cwd: dir, runsDir: path.join(dir, 'runs') };
  fs.mkdirSync(config.runsDir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'nightly.schedule.json'), JSON.stringify({ scheduleId: 's', taskId: 't', cadence: 'daily', lastRunAt }));
  const queued = new Set();
  // Mimics `omega durable-task due-run`: due once lastRunAt + 1 day has passed; the epoch id is that due time.
  const io = {
    async sh(cmd, args) {
      assert.equal(cmd, 'omega');
      const now = new Date(args[args.indexOf('--now') + 1]);
      const last = new Date(readJson(path.join(dir, 'nightly.schedule.json')).lastRunAt);
      const dueAt = new Date(last.getTime() + DAY_MS);
      const due = now >= dueAt;
      const nextEpochId = `night-gate-${stamp(due ? dueAt : now)}`;
      const alreadyQueued = due && queued.has(nextEpochId);
      if (due) queued.add(nextEpochId);
      return { code: 0, stdout: JSON.stringify({ receipt: { records: [{ due, dueReason: due ? 'interval_elapsed' : 'not_due', queued: due && !alreadyQueued, alreadyQueued, nextEpochId }] } }), stderr: '' };
    }
  };
  const logs = [];
  return { dir, config, io, log: (step, message) => logs.push(`${step}: ${message}`), logs };
}

const fakeExecute = (outcomes) => {
  const calls = [];
  const execute = async (mode) => {
    calls.push(mode);
    return { status: outcomes.shift() ?? 'succeeded' };
  };
  return { execute, calls };
};

test('epochToIso reads the due time out of an epoch id', () => {
  assert.equal(epochToIso('night-gate-20261219T203000Z'), '2026-12-19T20:30:00.000Z');
  assert.throws(() => epochToIso('nonsense'), /Cannot read a time/);
});

test('not due: nothing runs and lastRunAt does not move', async () => {
  const { config, io, log, dir } = setup();
  const { execute, calls } = fakeExecute([]);
  const result = await tick({ config, io, log, execute, now: () => new Date('2026-12-19T10:00:00Z') });
  assert.equal(result.ran, false);
  assert.deepEqual(calls, []);
  assert.equal(readJson(path.join(dir, 'nightly.schedule.json')).lastRunAt, '2026-12-18T20:30:00.000Z');
});

test('due: the night runs once, lastRunAt moves, and a repeated firing the same night runs nothing', async () => {
  const { config, io, log, dir } = setup();
  const { execute, calls } = fakeExecute(['succeeded']);
  const first = await tick({ config, io, log, execute, now: () => new Date('2026-12-19T20:31:00Z') });
  assert.deepEqual([first.ran, first.mode, first.ok], [true, 'start', true]);
  assert.equal(readJson(path.join(dir, 'nightly.schedule.json')).lastRunAt, '2026-12-19T20:30:00.000Z');
  const again = await tick({ config, io, log, execute, now: () => new Date('2026-12-19T20:45:00Z') });
  assert.equal(again.ran, false);
  assert.deepEqual(calls, ['start']);
});

test('a failed night leaves lastRunAt alone, so the next firing retries it', async () => {
  const { config, io, log, dir, logs } = setup();
  const { execute, calls } = fakeExecute(['failed', 'succeeded']);
  const first = await tick({ config, io, log, execute, now: () => new Date('2026-12-19T20:31:00Z') });
  assert.equal(first.ok, false);
  assert.equal(readJson(path.join(dir, 'nightly.schedule.json')).lastRunAt, '2026-12-18T20:30:00.000Z');
  assert.match(logs.join('\n'), /did not succeed/);
  const retry = await tick({ config, io, log, execute, now: () => new Date('2026-12-19T21:01:00Z') });
  assert.equal(retry.ok, true);
  assert.deepEqual(calls, ['start', 'start']);
  assert.equal(readJson(path.join(dir, 'nightly.schedule.json')).lastRunAt, '2026-12-19T20:30:00.000Z');
});

test('an unfinished run is resumed before anything else, and success closes its night', async () => {
  const { config, io, log, dir } = setup();
  writeJsonAtomic(path.join(config.runsDir, 'checkpoint.json'), { workflowRunId: 'w', checkpoint: { nextNodeIds: ['fixer'] } });
  writeJsonAtomic(path.join(config.runsDir, 'schedule-pending.json'), { epochId: 'night-gate-20261219T203000Z' });
  const { execute, calls } = fakeExecute(['succeeded']);
  const result = await tick({ config, io, log, execute, now: () => new Date('2026-12-19T23:00:00Z') });
  assert.deepEqual([result.mode, result.ok], ['resume', true]);
  assert.deepEqual(calls, ['resume']);
  assert.equal(readJson(path.join(dir, 'nightly.schedule.json')).lastRunAt, '2026-12-19T20:30:00.000Z');
});

test('a night that finished but never moved lastRunAt is closed out, not run twice', async () => {
  const { config, io, log, dir } = setup();
  writeJsonAtomic(path.join(config.runsDir, 'checkpoint.json'), { workflowRunId: 'w', checkpoint: { nextNodeIds: [] } });
  writeJsonAtomic(path.join(config.runsDir, 'schedule-pending.json'), { epochId: 'night-gate-20261219T203000Z' });
  const { execute, calls } = fakeExecute([]);
  const result = await tick({ config, io, log, execute, now: () => new Date('2026-12-19T23:00:00Z') });
  assert.equal(result.ran, false);
  assert.deepEqual(calls, []);
  assert.equal(readJson(path.join(dir, 'nightly.schedule.json')).lastRunAt, '2026-12-19T20:30:00.000Z');
});

test('a failing omega command is reported, not swallowed', async () => {
  const { config, log } = setup();
  const io = { sh: async () => ({ code: 1, stdout: '', stderr: 'store key missing' }) };
  await assert.rejects(tick({ config, io, log, execute: async () => ({ status: 'succeeded' }), now: () => new Date('2026-12-19T20:31:00Z') }), /omega due-run exited 1: store key missing/);
});
