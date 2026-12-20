// Pre-flight for the long unattended run: node --env-file=.env scripts/preflight.mjs [--hours 6 --interval 40]
// Read-only. Prints PASS, WARN or FAIL per check and exits 1 on any FAIL. Never prints a secret.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig, missingSettings } from '../src/config.js';
import { createSonarClient, rankSafeIssues } from '../src/sonar.js';
import { collectSupply, pickPackage } from '../src/supply.js';
import { loadCheckpoint, readJson } from '../src/store.js';

const argv = process.argv.slice(2);
const flag = (name, fallback) => Number(argv[argv.indexOf(name) + 1] || fallback);
const hours = flag('--hours', 6);
const interval = flag('--interval', 40);
const config = loadConfig(process.env, process.cwd());
let failed = false;
const report = (level, name, detail = '') => {
  if (level === 'FAIL') failed = true;
  console.log(`${level.padEnd(4)}  ${name}${detail ? `: ${detail}` : ''}`);
};

const [major, minor] = process.versions.node.split('.').map(Number);
report(major > 22 || (major === 22 && minor >= 18) ? 'PASS' : 'FAIL', 'Node 22.18 or later', process.versions.node);

const missing = missingSettings(config);
report(missing.length === 0 ? 'PASS' : 'FAIL', 'required settings in .env', missing.join(', '));
report(process.env.OMEGA_STORE_KEY ? 'PASS' : 'FAIL', 'OMEGA_STORE_KEY set');
report(process.env.OMEGA_MODEL ? 'PASS' : 'WARN', 'OMEGA_MODEL set', process.env.OMEGA_MODEL ? '' : 'the agents will run on their fallbacks');

// Sonar and GitHub reachability.
const sonar = createSonarClient({ host: config.sonarHost, token: config.sonarToken, projectKey: config.sonarProjectKey });
let issues = [];
try {
  issues = await sonar.openIssues();
  report('PASS', 'SonarQube token and target project', `${issues.length} open issues`);
} catch (err) {
  report('FAIL', 'SonarQube token and target project', err.message);
}
try {
  const res = await fetch(`https://api.github.com/repos/${config.githubRepo}`, { headers: { Authorization: `Bearer ${config.githubToken}`, 'User-Agent': 'night-gate' } });
  const body = await res.json();
  report(res.ok && body.permissions?.push ? 'PASS' : 'FAIL', 'GitHub token can push to the target', `HTTP ${res.status}`);
} catch (err) {
  report('FAIL', 'GitHub token can push to the target', err.message);
}

// Work available for the window: one issue per cycle, one package bump on the first cycles.
const attempted = readJson(path.join(config.runsDir, 'state.json'))?.attempted ?? [];
const safe = rankSafeIssues(issues, attempted);
const cycles = Math.ceil((hours * 60) / interval);
let pick;
try {
  const sh = async (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { cwd: config.targetDir, encoding: 'utf8', shell: true, ...opts });
    return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  pick = pickPackage(await collectSupply(sh, config.targetDir), attempted);
} catch (err) {
  report('WARN', 'Supply check', err.message);
}
report(safe.length >= 5 ? 'PASS' : 'WARN', 'safe issues for Scout', `${safe.length} (need 5 or more; ${cycles} cycles in the window, one issue each)`);
report(pick ? 'PASS' : 'WARN', 'a package bump for Supply', pick ? `${pick.name} ${pick.current} -> ${pick.target}` : 'none left');
report(safe.length >= cycles ? 'PASS' : 'WARN', 'work for every cycle', safe.length >= cycles ? '' : 'later cycles will be idle; the window still runs to its end');

// A clean runs/ folder, and no unfinished run.
const leftovers = fs.existsSync(config.runsDir) ? fs.readdirSync(config.runsDir).filter((f) => f !== '.gitkeep') : [];
report(leftovers.length === 0 ? 'PASS' : 'FAIL', 'runs/ is clean', leftovers.length ? `${leftovers.length} files left; run scripts/reset-runs.ps1` : '');
const saved = loadCheckpoint(config.runsDir);
report(!saved || (saved.checkpoint?.nextNodeIds ?? []).length === 0 ? 'PASS' : 'FAIL', 'no unfinished run saved');

console.log(failed ? '\nPre-flight FAILED.' : '\nPre-flight passed (warnings need a decision, not a fix).');
process.exit(failed ? 1 : 0);
