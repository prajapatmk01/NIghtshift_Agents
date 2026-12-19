import fs from 'node:fs';
import path from 'node:path';

/** Write JSON to a temp file, then rename it into place, so a kill mid-write keeps the previous file. */
export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function readJson(file, fallback = undefined) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

/**
 * Durable run state: step results and bookkeeping, kept next to the Omega checkpoint.
 * Every update is an atomic write, so a restart sees the last completed update.
 */
export function createStateStore(runsDir) {
  const file = path.join(runsDir, 'state.json');
  const load = () => readJson(file, { runId: undefined, results: {}, events: [], attempted: [] });
  return {
    file,
    load,
    /** A new run keeps the list of issue keys already attempted, so later runs move on to the next one. */
    reset(runId, startedAt) {
      const attempted = load().attempted ?? [];
      writeJsonAtomic(file, { runId, startedAt, results: {}, events: [], attempted });
    },
    addAttempted(key) {
      const state = load();
      state.attempted = [...new Set([...(state.attempted ?? []), key])];
      writeJsonAtomic(file, state);
    },
    setResult(step, value) {
      const state = load();
      state.results[step] = value;
      writeJsonAtomic(file, state);
    },
    addEvent(event) {
      const state = load();
      state.events.push(event);
      writeJsonAtomic(file, state);
    }
  };
}

export function checkpointPath(runsDir) {
  return path.join(runsDir, 'checkpoint.json');
}

export function saveCheckpoint(runsDir, event) {
  writeJsonAtomic(checkpointPath(runsDir), { workflowRunId: event.workflowRunId, checkpoint: event.checkpoint });
}

export function loadCheckpoint(runsDir) {
  return readJson(checkpointPath(runsDir));
}
