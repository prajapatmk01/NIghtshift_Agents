import { rankSafeIssues } from './sonar.js';
import { candidatesPrompt, parseScoutAnswer } from './agents.js';
import { collectSupply, pickPackage, pkgKey } from './supply.js';

export const branchFor = (runId) => `nightshift/${String(runId).replace(/[^\w.-]/g, '-')}`;

const filePart = (component = '') => component.split(':').slice(1).join(':') || component;

export function issuePrompt(issue) {
  return [
    `Fix exactly one SonarQube issue in this repository.`,
    `Rule: ${issue.rule}. File: ${filePart(issue.component)}${issue.line ? ` line ${issue.line}` : ''}.`,
    `Message: ${issue.message}`,
    `Follow CONTRIBUTING.md: keep the diff small, do not change public behaviour, add no dependencies,`,
    `do not touch sonar-project.properties, and run "npm test" before you finish. Change nothing else.`
  ].join('\n');
}

export function packagePrompt(pkg) {
  return [
    `Update exactly one npm package: ${pkg.name} from ${pkg.current ?? 'its current version'} to ${pkg.target} (${pkg.reason}).`,
    `Edit package.json and the lockfile with npm, then run "npm test". If the update breaks the tests, fix the call sites`,
    `with the smallest change. Follow CONTRIBUTING.md and change nothing else.`
  ].join('\n');
}

export function retryPrompt(gate) {
  const reasons = [];
  if (!gate.tests?.ok) reasons.push(`npm test failed:\n${gate.tests?.tail ?? ''}`);
  if (gate.sonar?.status === 'ERROR') reasons.push(`SonarQube quality gate failed on: ${gate.sonar.failed.join(', ') || 'unknown conditions'}`);
  return [
    `Your previous change on this branch did not pass. Make the smallest fix that turns it green.`,
    ...reasons,
    `Follow CONTRIBUTING.md, run "npm test", and change nothing unrelated.`
  ].join('\n');
}

const tail = (text, n = 1500) => (text.length > n ? text.slice(-n) : text);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The six desks. `io` carries everything that touches the outside world, so tests can pass fakes:
 * sh, sonar, github, tirion, sleep, now.
 */
export function createDesks({ config, io, log, state }) {
  const cwd = config.targetDir;
  const git = (...args) => io.sh('git', args, { cwd });
  const results = () => state.load().results;
  const wait = io.sleep ?? sleep;

  async function commitAll(message) {
    await git('add', '-A');
    const staged = await git('diff', '--cached', '--quiet');
    if (staged.code === 0) return false; // nothing staged
    const commit = await git('commit', '-m', message);
    if (commit.code !== 0) throw new Error(`git commit failed: ${tail(commit.stderr)}`);
    return true;
  }

  async function pollGate(pullRequest) {
    const deadline = Date.now() + config.gateWaitMs;
    for (;;) {
      const gate = await io.sonar.pullRequestGate(pullRequest);
      if (gate.status !== 'PENDING') return gate;
      if (Date.now() >= deadline) return { status: 'TIMEOUT', failed: [] };
      await wait(config.gatePollMs);
    }
  }

  async function checkBranch(branch, runId) {
    const tests = await io.sh('npm', ['test'], { cwd });
    const testsResult = { ok: tests.code === 0, tail: tail(tests.stdout + tests.stderr) };
    log('gate', `npm test ${testsResult.ok ? 'passed' : 'FAILED'}`);
    const push = await git('push', '--force-with-lease', '-u', 'origin', branch);
    if (push.code !== 0) throw new Error(`git push failed: ${tail(push.stderr)}`);
    let pr = await io.github.findPr(branch);
    if (!pr) {
      pr = await io.github.openDraftPr({
        head: branch, base: config.baseBranch,
        title: `Night Shift ${runId}: automated fixes`,
        body: 'Opened as a draft by Night Gate. It is marked ready only after the SonarQube quality gate passes.'
      });
      log('gate', `opened draft PR #${pr.number}`, { url: pr.url });
    }
    log('gate', `waiting for SonarQube gate on PR #${pr.number}`);
    const sonar = await pollGate(pr.number);
    log('gate', `SonarQube gate: ${sonar.status}${sonar.failed?.length ? ` (${sonar.failed.join(', ')})` : ''}`);
    return { tests: testsResult, sonar, pr };
  }

  const green = (gate) => gate.tests.ok && gate.sonar.status === 'OK';

  return {
    /** Scout, part 1: read open issues and keep the safe candidates. The Scout agent chooses among them. */
    async scoutScan() {
      const issues = await io.sonar.openIssues();
      const attempted = state.load().attempted ?? [];
      const candidates = rankSafeIssues(issues, attempted).slice(0, 8);
      log('scout', `${candidates.length} safe candidates among ${issues.length} open issues`);
      return { openIssues: issues.length, candidates, prompt: candidates.length ? candidatesPrompt(candidates) : 'CANDIDATES\n(none)' };
    },

    /** Scout, part 2: accept the agent's choice only if it is one of the candidates, else use the best-ranked one. */
    async scoutPick({ answer, model }) {
      const { openIssues, candidates } = results().scout_scan;
      if (candidates.length === 0) {
        log('scout', 'no safe issue to pick');
        return { openIssues, issue: null, byModel: false };
      }
      const choice = parseScoutAnswer(answer);
      const chosen = choice && candidates.find((c) => c.key === choice.key);
      if (chosen) {
        log('scout', `agent (${model}) picked ${chosen.rule} ${filePart(chosen.component)}:${chosen.line ?? '?'}: ${choice.why}`);
        return { openIssues, issue: chosen, byModel: true, rationale: choice.why };
      }
      const reason = choice ? 'the agent chose a key outside the candidates' : 'the agent gave no usable answer';
      log('scout', `fallback: ${reason}; using the best-ranked candidate ${candidates[0].rule}`);
      return { openIssues, issue: candidates[0], byModel: false, fallback: reason };
    },

    async supply() {
      // The crew leaves the target on its last nightshift branch, with node_modules from that branch. Audit a clean base instead,
      // or a later cycle would see the earlier cycle's bump (or a node_modules that disagrees with the lockfile).
      await git('checkout', config.baseBranch);
      const pulled = await git('pull', '--ff-only', 'origin', config.baseBranch);
      if (pulled.code !== 0) log('supply', `could not fast-forward ${config.baseBranch}; auditing the local copy`);
      const installed = await io.sh('npm', ['ci'], { cwd });
      if (installed.code !== 0) log('supply', `npm ci failed: ${tail(installed.stderr, 300)}`);
      const found = await collectSupply(io.sh, cwd);
      const pkg = pickPackage(found, state.load().attempted ?? []);
      log('supply', pkg ? `picked ${pkg.name} ${pkg.current ?? '?'} -> ${pkg.target} (${pkg.reason})` : 'no package to update');
      return { pkg: pkg ?? null };
    },

    async fixer({ runId }) {
      const { scout, supply } = results();
      const branch = branchFor(runId);
      if (!scout?.issue && !supply?.pkg) {
        log('fixer', 'nothing to fix');
        return { branch, changed: false, changes: [] };
      }
      // Idempotent start: a restart in the middle of this step rebuilds the branch from the base.
      await git('checkout', config.baseBranch);
      await git('checkout', '-B', branch);
      if (scout?.issue) state.addAttempted(scout.issue.key);
      if (supply?.pkg) state.addAttempted(pkgKey(supply.pkg));
      const changes = [];
      for (const [kind, prompt, label] of [
        ['issue', scout?.issue && issuePrompt(scout.issue), 'issue'],
        ['package', supply?.pkg && packagePrompt(supply.pkg), 'package']
      ]) {
        if (!prompt) continue;
        log('fixer', `handing the ${kind} change to Tirion`);
        const run = await io.tirion.run({ prompt, cwd, label, network: kind === 'package' });
        const committed = run.ok && (await commitAll(kind === 'issue' ? `Fix ${scout.issue.rule}: ${scout.issue.message}` : `Update ${supply.pkg.name} to ${supply.pkg.target}`));
        log('fixer', `Tirion ${run.ok ? 'finished' : `failed (${run.status})`}; ${committed ? 'committed' : 'no change committed'}`);
        changes.push({ kind, tirionOk: run.ok, committed, summary: run.summary });
      }
      return { branch, changed: changes.some((c) => c.committed), changes };
    },

    async gate({ runId }) {
      const fixer = results().fixer;
      if (!fixer?.changed) {
        log('gate', 'skipped: no change to check');
        return { skipped: true };
      }
      return checkBranch(fixer.branch, runId);
    },

    async closer({ runId }) {
      const { fixer, gate } = results();
      if (!gate || gate.skipped) {
        log('closer', 'skipped: no pull request to close out');
        return { skipped: true };
      }
      let current = gate;
      let secondAttempt = false;
      if (!green(current)) {
        secondAttempt = true;
        log('closer', 'gate is red; giving Tirion one more attempt');
        const run = await io.tirion.run({ prompt: retryPrompt(current), cwd, label: 'retry' });
        const committed = run.ok && (await commitAll('Address failed checks'));
        log('closer', `second attempt ${committed ? 'committed a change' : 'changed nothing'}`);
        if (committed) current = await checkBranch(fixer.branch, runId);
      }
      let ready = false;
      if (green(current)) {
        ready = await io.github.markReady(current.pr.nodeId ?? (await io.github.findPr(fixer.branch)).nodeId);
        log('closer', ready ? `PR #${current.pr.number} marked ready: gate is green` : 'gate is green but the PR could not be marked ready');
      } else {
        log('closer', `PR #${current.pr.number} stays a draft: gate is red`);
      }
      return { secondAttempt, ready, final: current };
    },

    // The scribe lives in report.js; run.js wires it in so the report can also read the log.
    results
  };
}
