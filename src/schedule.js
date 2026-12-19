import fs from 'node:fs';
import path from 'node:path';
import { loadCheckpoint, readJson, writeJsonAtomic } from './store.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** "night-gate-20261219T203000Z" -> "2026-12-19T20:30:00.000Z". */
export function epochToIso(epochId) {
  const m = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(epochId ?? '');
  if (!m) throw new Error(`Cannot read a time from epoch id ${epochId}`);
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
}

const unfinished = (saved) => Boolean(saved) && (saved.checkpoint?.nextNodeIds ?? []).length > 0;

/**
 * One cron firing (cookbook 41, adapted). `omega durable-task due-run` decides whether tonight is due and queues it
 * at most once. lastRunAt in the schedule file moves forward only after a night succeeds, so a late or repeated
 * firing queues the same epoch once and a failed night is retried. An unfinished run is always resumed first.
 *
 * We use only due-run: `omega worker` drains a model agent spec, not our JavaScript workflow, so the work itself
 * is done by `execute`.
 */
export async function tick({ config, io, execute, log, now = () => new Date(), scheduleFile = 'nightly.schedule.json', specFile = 'omega.agent.json' }) {
  const schedulePath = path.join(config.cwd, scheduleFile);
  const pendingPath = path.join(config.runsDir, 'schedule-pending.json');

  const advance = (epochId) => {
    const schedule = readJson(schedulePath);
    const next = epochToIso(epochId);
    if (next > (schedule.lastRunAt ?? '')) writeJsonAtomic(schedulePath, { ...schedule, lastRunAt: next });
    fs.rmSync(pendingPath, { force: true });
    log('schedule', `night ${epochId} succeeded; lastRunAt moved to ${next}`);
  };

  const dueRun = async () => {
    const res = await io.sh('omega', [
      'durable-task', 'due-run', '--spec', specFile, '--schedule-file', scheduleFile,
      '--run-store', '.omega/runs.json', '--input-template', 'Night Gate {epochId}',
      '--now', now().toISOString(), '--json'
    ], { cwd: config.cwd, env: { OMEGA_NO_UPDATE_CHECK: '1' } });
    if (res.code !== 0) throw new Error(`omega due-run exited ${res.code}: ${res.stderr.trim().slice(-300)}`);
    return JSON.parse(res.stdout).receipt.records[0];
  };

  let pending = readJson(pendingPath);
  const saved = loadCheckpoint(config.runsDir);

  // A night that finished but whose lastRunAt was not moved yet (a crash in between): close it out now.
  if (pending && saved && !unfinished(saved)) {
    advance(pending.epochId);
    pending = undefined;
  }

  if (unfinished(saved)) {
    const epochId = pending?.epochId;
    log('schedule', 'an unfinished run exists; resuming it before anything else');
    const out = await execute('resume');
    if (out.status === 'succeeded' && epochId) advance(epochId);
    return { ran: true, mode: 'resume', ok: out.status === 'succeeded' };
  }

  const record = await dueRun();
  if (!record.due) {
    log('schedule', `not due (${record.dueReason}); nothing to run`);
    return { ran: false, reason: record.dueReason };
  }
  log('schedule', `due (${record.dueReason}), epoch ${record.nextEpochId}, ${record.alreadyQueued ? 'already queued' : 'queued'}`);
  writeJsonAtomic(pendingPath, { epochId: record.nextEpochId });
  const out = await execute('start');
  const ok = out.status === 'succeeded';
  if (ok) advance(record.nextEpochId);
  else log('schedule', `night ${record.nextEpochId} did not succeed (${out.status}); lastRunAt stays, the next firing retries`);
  return { ran: true, mode: 'start', ok };
}
