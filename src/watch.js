import fs from 'node:fs';
import path from 'node:path';
import { createStateStore, readJson, writeJsonAtomic } from './store.js';

const MINUTE = 60_000;

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Long-run mode for the unattended window. It runs one crew cycle per interval until the window ends:
 * an unfinished cycle is resumed first, otherwise a fresh one starts (one pull request per cycle), and the
 * issues already attempted are skipped. Between cycles it writes a heartbeat line so the log shows the process
 * was alive. The window is saved in runs/watch.json, so a restarted watcher continues the same window.
 */
export async function watch({
  config, execute, log, hours = 6, intervalMin = 40, heartbeatMin = 5,
  now = () => new Date(), sleep = realSleep, maxCycles = Infinity, stopWhenIdle = false
}) {
  const file = path.join(config.runsDir, 'watch.json');
  const state = createStateStore(config.runsDir);
  let win = readJson(file);
  if (win && !win.finishedAt) {
    log('watch', `continuing the window that started ${win.startedAt}`);
  } else {
    win = { startedAt: now().toISOString(), hours, intervalMin, cycles: [] };
    writeJsonAtomic(file, win);
    log('watch', `window of ${hours}h started, one cycle every ${intervalMin} min`);
  }
  const deadline = new Date(win.startedAt).getTime() + win.hours * 60 * MINUTE;
  const save = () => writeJsonAtomic(file, win);

  const runCycle = async () => {
    const n = win.cycles.length + 1;
    const cycle = { n, startedAt: now().toISOString() };
    log('watch', `cycle ${n} started`);
    try {
      const out = await execute('auto');
      cycle.status = out.status;
    } catch (err) {
      cycle.status = 'error';
      cycle.error = err.message;
      log('error', `cycle ${n} threw: ${err.message}`);
    }
    const current = state.load();
    cycle.runId = current.runId;
    cycle.nothingToDo = !current.results?.scout?.issue && !current.results?.supply?.pkg;
    cycle.pr = current.results?.closer?.final?.pr?.number ?? current.results?.gate?.pr?.number;
    cycle.ready = Boolean(current.results?.closer?.ready);
    cycle.endedAt = now().toISOString();
    win.cycles.push(cycle);
    save();
    log('watch', `cycle ${n} ended: ${cycle.status}${cycle.pr ? `, PR #${cycle.pr}${cycle.ready ? ' ready' : ' draft'}` : ''}`);
    return cycle;
  };

  let stopReason = 'window ended';
  while (win.cycles.length < maxCycles && now().getTime() < deadline) {
    const cycle = await runCycle();
    if (cycle.nothingToDo && cycle.status === 'succeeded') {
      if (stopWhenIdle) {
        stopReason = 'nothing left to fix';
        break;
      }
      log('watch', 'nothing left to fix this cycle; staying alive until the window ends in case new work appears');
    }
    const nextAt = Math.min(now().getTime() + win.intervalMin * MINUTE, deadline);
    while (now().getTime() < nextAt) {
      const step = Math.min(heartbeatMin * MINUTE, nextAt - now().getTime());
      await sleep(step);
      if (now().getTime() < nextAt) log('watch', `alive; next cycle at ${new Date(nextAt).toISOString()}`);
    }
  }
  if (win.cycles.length >= maxCycles) stopReason = 'cycle limit reached';

  win.finishedAt = now().toISOString();
  win.stopReason = stopReason;
  save();
  const summary = watchSummary(win);
  fs.writeFileSync(path.join(config.runsDir, 'watch-summary.md'), summary);
  log('watch', `finished: ${stopReason}; ${win.cycles.length} cycles; summary in watch-summary.md`);
  return win;
}

export function watchSummary(win) {
  const minutes = Math.round((new Date(win.finishedAt ?? win.startedAt) - new Date(win.startedAt)) / MINUTE);
  const lines = [
    '# Night Shift long run', '',
    `Started ${win.startedAt}, finished ${win.finishedAt ?? 'not yet'} (${minutes} minutes). Stopped because: ${win.stopReason ?? 'still running'}.`,
    '', '| Cycle | Started | Ended | Result | Pull request |', '| --- | --- | --- | --- | --- |'
  ];
  for (const c of win.cycles) {
    lines.push(`| ${c.n} | ${c.startedAt} | ${c.endedAt} | ${c.status}${c.error ? ` (${c.error})` : ''} | ${c.pr ? `#${c.pr} ${c.ready ? 'ready' : 'draft'}` : c.nothingToDo ? 'nothing to fix' : 'none'} |`);
  }
  lines.push('', `Per-cycle reports are the \`report-*.md\` files in this folder; every step is in \`night.log\`.`, '');
  return lines.join('\n');
}
