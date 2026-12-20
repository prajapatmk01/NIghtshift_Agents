import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickSafeIssue, effortMinutes, createSonarClient } from '../src/sonar.js';
import { pickPackage } from '../src/supply.js';
import { parseFinalText, failureNote } from '../src/tirion.js';
import { buildReport } from '../src/report.js';
import { issuePrompt, branchFor } from '../src/desks.js';
import { missingSettings, loadConfig } from '../src/config.js';

test('effortMinutes parses Sonar effort strings', () => {
  assert.equal(effortMinutes('5min'), 5);
  assert.equal(effortMinutes('1h30min'), 90);
  assert.equal(effortMinutes('2h'), 120);
  assert.equal(effortMinutes(undefined), 999);
  assert.equal(effortMinutes('soon'), 999);
});

test('pickSafeIssue prefers small effort, skips tests, hotspots, duplications and attempted keys', () => {
  const issues = [
    { key: 'big', type: 'CODE_SMELL', severity: 'MAJOR', effort: '1h', component: 'p:src/a.js', rule: 'x' },
    { key: 'small', type: 'CODE_SMELL', severity: 'MINOR', effort: '2min', component: 'p:src/b.js', rule: 'x' },
    { key: 'inTest', type: 'CODE_SMELL', severity: 'BLOCKER', effort: '1min', component: 'p:test/a.test.js', rule: 'x' },
    { key: 'hotspot', type: 'SECURITY_HOTSPOT', severity: 'BLOCKER', effort: '1min', component: 'p:src/c.js', rule: 'x' },
    { key: 'dup', type: 'CODE_SMELL', severity: 'MAJOR', effort: '1min', component: 'p:src/d.js', rule: 'common-js:DuplicatedBlocks' }
  ];
  assert.equal(pickSafeIssue(issues).key, 'small');
  assert.equal(pickSafeIssue(issues, ['small']).key, 'big');
  assert.equal(pickSafeIssue([]), undefined);
});

test('pickPackage prefers a fixable vulnerability, then the smallest outdated jump', () => {
  const audit = { vulnerabilities: { lodash: { name: 'lodash', severity: 'high', isDirect: true, fixAvailable: { version: '4.17.21' } } } };
  const outdated = { lodash: { current: '4.17.15', latest: '4.17.21' }, chalk: { current: '4.0.0', latest: '5.0.0' } };
  assert.deepEqual(pickPackage({ audit, outdated }), { name: 'lodash', current: '4.17.15', target: '4.17.21', reason: 'npm audit: high vulnerability' });
  const pick = pickPackage({ outdated });
  assert.equal(pick.name, 'lodash');
  assert.equal(pickPackage({ outdated: { a: { current: '1.0.0', latest: '1.0.0' } } }), undefined);
});

test('pickPackage skips a bump that was already attempted and moves to the next', () => {
  const audit = { vulnerabilities: { a: { name: 'a', severity: 'high', fixAvailable: { version: '2.0.0' } }, b: { name: 'b', severity: 'low', fixAvailable: { version: '3.0.0' } } } };
  assert.equal(pickPackage({ audit, outdated: {} }).name, 'a');
  assert.equal(pickPackage({ audit, outdated: {} }, ['pkg:a@2.0.0']).name, 'b');
  assert.equal(pickPackage({ audit, outdated: {} }, ['pkg:a@2.0.0', 'pkg:b@3.0.0']), undefined);
});

test('pickPackage never hands out an unpinned "latest"', () => {
  const audit = { vulnerabilities: { lodash: { name: 'lodash', severity: 'high', isDirect: true, fixAvailable: true } } };
  assert.equal(pickPackage({ audit, outdated: {} }), undefined);
  assert.equal(pickPackage({ audit, outdated: { lodash: { current: '4.17.15', latest: '4.18.1' } } }).target, '4.18.1');
});

test('parseFinalText reads result-json and tolerates noise', () => {
  assert.equal(parseFinalText('log line\n{"final_text":"ok","outcome":{"status":"completed"}}'), 'ok');
  assert.equal(parseFinalText('not json'), undefined);
  assert.equal(parseFinalText(''), undefined);
});

test('the Sonar client maps issues and treats a missing PR analysis as pending', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('issues/search')) return { ok: true, status: 200, json: async () => ({ issues: [{ key: 'k', rule: 'r', type: 'BUG', severity: 'MAJOR', component: 'c' }] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const sonar = createSonarClient({ host: 'https://s.test', token: 't', projectKey: 'p', fetchImpl });
  assert.equal((await sonar.openIssues())[0].key, 'k');
  assert.deepEqual(await sonar.pullRequestGate(3), { status: 'PENDING', failed: [] });
  const none = createSonarClient({ host: 'https://s.test', token: 't', projectKey: 'p', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ projectStatus: { status: 'NONE', conditions: [] } }) }) });
  assert.deepEqual(await none.pullRequestGate(3), { status: 'PENDING', failed: [] }, 'status NONE means not analysed yet');
  const red = createSonarClient({ host: 'https://s.test', token: 't', projectKey: 'p', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ projectStatus: { status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_coverage' }, { status: 'OK', metricKey: 'x' }] } }) }) });
  assert.deepEqual(await red.pullRequestGate(3), { status: 'ERROR', failed: ['new_coverage'] });
});

test('failureNote keeps the stderr tail when Tirion gave no final text', () => {
  assert.equal(failureNote({ error: 'boom' }, undefined), 'boom');
  assert.equal(failureNote({}, { summary: 'exited 1', stderr: 'bad flag\n' }), 'exited 1 | stderr: bad flag');
  assert.equal(failureNote({}, { summary: 's', stderr: '', stdout: 'out' }), 's | stdout: out');
});

test('buildReport is honest about failures and names the one decision for a person', () => {
  const state = {
    runId: 'r1', startedAt: '2026-12-20T00:00:00.000Z', events: [],
    results: {
      scout: { openIssues: 3, issue: { rule: 'S1', component: 'p:src/a.js', line: 4, message: 'm' } },
      supply: { pkg: null },
      fixer: { changed: true, changes: [{ kind: 'issue', committed: true, tirionOk: true }] },
      gate: { tests: { ok: true }, sonar: { status: 'ERROR', failed: ['coverage'] }, pr: { number: 9 } },
      closer: { secondAttempt: true, ready: false, final: { tests: { ok: true }, sonar: { status: 'ERROR', failed: ['coverage'] }, pr: { number: 9, url: 'u' } } }
    }
  };
  const text = buildReport({ state });
  assert.match(text, /needed a second Tirion attempt/);
  assert.match(text, /Not passed \(ERROR: coverage\)/);
  assert.match(text, /still a draft with a red gate/);
});

test('prompts, branch names and config', () => {
  assert.match(issuePrompt({ rule: 'S1', component: 'p:src/a.js', line: 3, message: 'm' }), /src\/a\.js line 3/);
  assert.equal(branchFor('2026-12-20T01:02:03'), 'nightshift/2026-12-20T01-02-03');
  const config = loadConfig({ SONAR_TOKEN: 't' }, 'C:/x');
  assert.deepEqual(missingSettings(config), ['SONAR_PROJECT_KEY', 'GITHUB_TOKEN', 'GITHUB_REPO']);
});
