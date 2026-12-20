import { pathToFileURL } from 'node:url';
import { loadConfig, missingSettings } from './config.js';
import { createLogger, readLog } from './log.js';
import { createStateStore, loadCheckpoint, saveCheckpoint } from './store.js';
import { createCrewTools, crewWorkflow, createRunner } from './workflow.js';
import { createSonarClient } from './sonar.js';
import { createGithubClient } from './github.js';
import { createTirionWorker } from './tirion.js';
import { createModel, noModelProvider } from './agents.js';
import { tick } from './schedule.js';
import { watch } from './watch.js';
import { sh } from './shell.js';

const finished = (checkpoint) => !checkpoint || (checkpoint.checkpoint?.nextNodeIds ?? []).length === 0;

export function liveIo(config) {
  return {
    sh,
    model: createModel(config),
    sonar: createSonarClient({ host: config.sonarHost, token: config.sonarToken, projectKey: config.sonarProjectKey }),
    github: createGithubClient({ token: config.githubToken, repo: config.githubRepo }),
    tirion: createTirionWorker({ bin: config.tirionBin, runsDir: config.runsDir, timeoutMs: config.tirionTimeoutMs })
  };
}

/**
 * Start a fresh run, or resume the saved one. Returns the workflow output.
 * `io` and `now` are injectable so tests can run the crew against fakes.
 */
export async function execute(mode, { config, io, now = () => new Date() }) {
  const log = createLogger(config.runsDir, now);
  const state = createStateStore(config.runsDir);
  const saved = loadCheckpoint(config.runsDir);
  const resuming = mode === 'resume' || (mode === 'auto' && !finished(saved));
  if (resuming && !saved) throw new Error('No saved checkpoint to resume from.');
  if (resuming && finished(saved)) throw new Error('The saved run already finished; use start for a new one.');

  const tools = createCrewTools({ config, io, log, state, now });
  const onEvent = (event) => {
    // A failed run writes a final 'failed' checkpoint with no next nodes. Keep the last good one instead,
    // so the next start retries from the step that failed and nothing finished is repeated.
    if (event.kind === 'workflow.checkpointed' && event.checkpoint.phase !== 'failed') saveCheckpoint(config.runsDir, event);
    if (event.kind === 'workflow.step.started') log('step', `${event.nodeId ?? '?'} started`);
    if (event.kind === 'workflow.step.failed') log('error', `step ${event.nodeId ?? '?'} failed`);
  };
  const runner = createRunner({ tools, onEvent, model: io.model, onModelFailure: (err) => log('error', `model call failed: ${err.message}`) });

  const modelId = (io.model ?? noModelProvider()).id;
  if (resuming) {
    const { checkpoint } = saved;
    const priorLog = readLog(config.runsDir);
    const stoppedAfter = priorLog.at(-1)?.at;
    state.addEvent({ kind: 'resumed', at: now().toISOString(), stoppedAfter, nextNodes: checkpoint.nextNodeIds });
    log('resume', `resuming from ${checkpoint.nextNodeIds.join(', ')}; finished steps are not repeated`);
    return runner.resume(crewWorkflow(modelId), { input: checkpoint.state.input }, { checkpoint });
  }
  const startedAt = now().toISOString();
  const runId = startedAt.replace(/[:.]/g, '-');
  state.reset(runId, startedAt);
  log('start', `new run ${runId}`);
  return runner.run(crewWorkflow(modelId), { input: { runId } });
}

async function main(argv) {
  const mode = argv[0] ?? 'auto';
  const config = loadConfig();
  if (mode === 'status') {
    const saved = loadCheckpoint(config.runsDir);
    console.log(saved ? `checkpoint: next ${saved.checkpoint.nextNodeIds.join(', ') || '(finished)'}` : 'no checkpoint');
    return 0;
  }
  if (!['start', 'resume', 'auto', 'schedule', 'watch'].includes(mode)) {
    console.error('usage: node src/run.js [start|resume|auto|schedule|watch|status]  (watch: --hours N --interval MIN)');
    return 2;
  }
  const missing = missingSettings(config);
  if (missing.length > 0) {
    console.error(`Missing settings: ${missing.join(', ')}. See .env.example.`);
    return 2;
  }
  const io = liveIo(config);
  try {
    if (mode === 'schedule') {
      const result = await tick({ config, io, log: createLogger(config.runsDir), execute: (m) => execute(m, { config, io }) });
      console.log(result.ran ? `ran (${result.mode}): ${result.ok ? 'succeeded' : 'did not succeed'}` : `not run: ${result.reason}`);
      return result.ran && !result.ok ? 1 : 0;
    }
    if (mode === 'watch') {
      const flag = (name, fallback) => Number(argv[argv.indexOf(name) + 1] || fallback);
      const win = await watch({ config, log: createLogger(config.runsDir), execute: (m) => execute(m, { config, io }), hours: flag('--hours', 6), intervalMin: flag('--interval', 40), stopWhenIdle: argv.includes('--stop-when-idle') });
      console.log(`watch finished: ${win.stopReason}; ${win.cycles.length} cycles`);
      return 0;
    }
    const out = await execute(mode, { config, io });
    console.log(`status: ${out.status}`);
    return out.status === 'succeeded' ? 0 : 1;
  } finally {
    io.tirion.dispose();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    console.error(err.message);
    process.exit(1);
  });
}
