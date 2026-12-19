import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execute } from '../src/run.js';
import { loadConfig } from '../src/config.js';
import { readLog } from '../src/log.js';
import { loadCheckpoint } from '../src/store.js';
import { functionModel } from '@future-agi/omega-core/testing';

const lastUser = (request) => String(request.messages.findLast((m) => m.role === 'user')?.content ?? '');

/** A scripted model: the Scout answers with `pick`, the Scribe writes a fixed narrative. */
function crewModel({ pick = 'A2', scout, scribe } = {}) {
  return functionModel({
    id: 'fake-crew-model',
    respond: (request) => {
      const text = lastUser(request);
      if (text.startsWith('CANDIDATES')) {
        if (scout instanceof Error) return scout;
        return scout ?? `{"key":"${pick}","why":"smallest safe diff"}`;
      }
      if (scribe instanceof Error) return scribe;
      return scribe ?? 'Tonight the crew fixed one issue and left one pull request for review. Nothing else needs attention.';
    }
  });
}

const ISSUES = [
  { key: 'A1', rule: 'javascript:S1481', type: 'CODE_SMELL', severity: 'MINOR', effort: '5min', component: 'proj:src/extract.js', line: 1, message: 'Remove unused import' },
  { key: 'A2', rule: 'javascript:S3776', type: 'CODE_SMELL', severity: 'MAJOR', effort: '20min', component: 'proj:src/report.js', line: 9, message: 'Reduce complexity' }
];
const OUTDATED = { lodash: { current: '4.17.15', latest: '4.17.21' } };

function fakes({ tirionFailsOn, gateStatus = 'OK', model = crewModel() } = {}) {
  const calls = { scout: 0, supply: 0, tirion: [], push: 0, ready: 0, draft: 0, sh: [] };
  let broke = false;
  const io = {
    model,
    sleep: async () => {},
    async sh(cmd, args) {
      calls.sh.push(`${cmd} ${args[0]}`);
      if (cmd === 'npm' && args[0] === 'audit') return { code: 0, stdout: '{}', stderr: '' };
      if (cmd === 'npm' && args[0] === 'outdated') { calls.supply += 1; return { code: 1, stdout: JSON.stringify(OUTDATED), stderr: '' }; }
      if (cmd === 'git' && args[0] === 'diff') return { code: 1, stdout: '', stderr: '' }; // something is staged
      if (cmd === 'git' && args[0] === 'push') calls.push += 1;
      return { code: 0, stdout: '', stderr: '' };
    },
    sonar: {
      async openIssues() { calls.scout += 1; return ISSUES; },
      async pullRequestGate() { return { status: gateStatus, failed: gateStatus === 'ERROR' ? ['coverage'] : [] }; }
    },
    github: {
      async findPr() { return undefined; },
      async openDraftPr() { calls.draft += 1; return { number: 7, url: 'https://example.test/pr/7', nodeId: 'N7' }; },
      async markReady() { calls.ready += 1; return true; }
    },
    tirion: {
      async run({ label }) {
        calls.tirion.push(label);
        if (label === tirionFailsOn && !broke) { broke = true; throw new Error('process killed'); }
        return { ok: true, status: 'succeeded', exitCode: 0, summary: `done ${label}` };
      }
    }
  };
  return { io, calls };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-gate-'));
  const config = { ...loadConfig({}, dir), runsDir: path.join(dir, 'runs'), targetDir: dir, gatePollMs: 1, gateWaitMs: 50 };
  return { dir, config };
}

test('a full night: green gate marks the PR ready and writes the report', async () => {
  const { config } = setup();
  const { io, calls } = fakes();
  const out = await execute('start', { config, io });
  assert.equal(out.status, 'succeeded');
  assert.deepEqual(calls.tirion, ['issue', 'package']);
  assert.equal(calls.draft, 1);
  assert.equal(calls.ready, 1);
  const report = fs.readdirSync(config.runsDir).find((f) => f.startsWith('report-'));
  assert.ok(report, 'report file exists');
  const text = fs.readFileSync(path.join(config.runsDir, report), 'utf8');
  assert.match(text, /marked ready/);
  assert.match(text, /without a restart/);
  assert.ok(readLog(config.runsDir).every((l) => /^\d{4}-\d{2}-\d{2}T/.test(l.at)), 'every log line is timestamped');
});

test('Supply audits a clean copy of the base branch, not whatever branch the last cycle left behind', async () => {
  const { config } = setup();
  const { io, calls } = fakes();
  await execute('start', { config, io });
  const before = calls.sh.slice(0, calls.sh.indexOf('npm audit'));
  assert.deepEqual(before.slice(-3), ['git checkout', 'git pull', 'npm ci']);
});

test('a red gate gets one more Tirion attempt and the PR stays a draft', async () => {
  const { config } = setup();
  const { io, calls } = fakes({ gateStatus: 'ERROR' });
  const out = await execute('start', { config, io });
  assert.equal(out.status, 'succeeded');
  assert.deepEqual(calls.tirion, ['issue', 'package', 'retry']);
  assert.equal(calls.ready, 0);
  const report = fs.readFileSync(path.join(config.runsDir, fs.readdirSync(config.runsDir).find((f) => f.startsWith('report-'))), 'utf8');
  assert.match(report, /second Tirion attempt/);
  assert.match(report, /still a draft/);
});

test('pull the plug: a crash mid-job resumes from the last saved step without repeating finished desks', async () => {
  const { config } = setup();
  const first = fakes({ tirionFailsOn: 'package' });
  await execute('start', { config, io: first.io }).catch(() => {});
  const saved = loadCheckpoint(config.runsDir);
  assert.ok(saved.checkpoint.nextNodeIds.length > 0, 'run is unfinished');
  assert.equal(first.calls.scout, 1);

  const second = fakes();
  const out = await execute('resume', { config, io: second.io });
  assert.equal(out.status, 'succeeded');
  assert.equal(second.calls.scout, 0, 'scout is not repeated');
  assert.equal(second.calls.supply, 0, 'supply is not repeated');
  assert.equal(second.calls.ready, 1);
  const report = fs.readFileSync(path.join(config.runsDir, fs.readdirSync(config.runsDir).find((f) => f.startsWith('report-'))), 'utf8');
  assert.match(report, /Stopped after .* resumed .* from step/);
});

test('auto mode starts fresh when nothing is saved, and resume with no checkpoint is refused', async () => {
  const { config } = setup();
  await assert.rejects(execute('resume', { config, io: fakes().io }), /No saved checkpoint/);
  const out = await execute('auto', { config, io: fakes().io });
  assert.equal(out.status, 'succeeded');
  await assert.rejects(execute('resume', { config, io: fakes().io }), /already finished/);
});

const readReport = (config) => fs.readFileSync(path.join(config.runsDir, fs.readdirSync(config.runsDir).find((f) => f.startsWith('report-'))), 'utf8');
const logText = (config) => readLog(config.runsDir).map((l) => `${l.step}: ${l.message}`).join('\n');

test('the Scout agent chooses among the candidates and the Scribe agent writes the summary', async () => {
  const { config } = setup();
  const { io } = fakes({ model: crewModel({ pick: 'A2' }) });
  const out = await execute('start', { config, io });
  assert.equal(out.status, 'succeeded');
  const log = logText(config);
  assert.match(log, /scout: agent \(fake-crew-model\) picked javascript:S3776/);
  assert.match(log, /narrative by agent \(fake-crew-model\)/);
  const report = readReport(config);
  assert.match(report, /## Summary/);
  assert.match(report, /Tonight the crew fixed one issue/);
  assert.match(report, /chosen by the Scout agent: smallest safe diff/);
});

test('an agent choice outside the candidates falls back to the best-ranked issue', async () => {
  const { config } = setup();
  const { io } = fakes({ model: crewModel({ pick: 'NOT-A-KEY' }) });
  await execute('start', { config, io });
  assert.match(logText(config), /scout: fallback: the agent chose a key outside the candidates; using the best-ranked candidate javascript:S1481/);
  assert.match(readReport(config), /agent fallback: the agent chose a key outside the candidates/);
});

test('a model that throws never fails the night: both agents fall back and the report still gets written', async () => {
  const { config } = setup();
  const boom = new Error('provider 503');
  const { io } = fakes({ model: crewModel({ scout: boom, scribe: boom }) });
  const out = await execute('start', { config, io });
  assert.equal(out.status, 'succeeded');
  const log = logText(config);
  assert.match(log, /model call failed: provider 503/);
  assert.match(log, /scout: fallback: the agent gave no usable answer/);
  assert.match(log, /scribe: fallback: no usable narrative/);
  assert.doesNotMatch(readReport(config), /## Summary/);
});

test('with no model configured the crew still runs, using the fallbacks', async () => {
  const { config } = setup();
  const { io } = fakes();
  delete io.model;
  const out = await execute('start', { config, io });
  assert.equal(out.status, 'succeeded');
  assert.match(logText(config), /scout: fallback: the agent gave no usable answer/);
});

test('issues already attempted in an earlier run are not picked again', async () => {
  const { config } = setup();
  await execute('start', { config, io: fakes({ model: crewModel({ pick: 'A1' }) }).io });
  const second = fakes({ model: crewModel({ pick: 'A1' }) });
  await execute('start', { config, io: second.io });
  // A1 was attempted, so only A2 is a candidate; the model's A1 is outside the list and A2 is used.
  assert.match(logText(config), /fallback: the agent chose a key outside the candidates; using the best-ranked candidate javascript:S3776/);
});
