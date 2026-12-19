import fs from 'node:fs';
import path from 'node:path';

/**
 * Timestamped run log. Every line goes to runs/night.log (human) and runs/night.jsonl (machine).
 * `now` is injectable so tests get stable timestamps.
 */
export function createLogger(runsDir, now = () => new Date()) {
  fs.mkdirSync(runsDir, { recursive: true });
  const text = path.join(runsDir, 'night.log');
  const json = path.join(runsDir, 'night.jsonl');
  return function log(step, message, data) {
    const at = now().toISOString();
    fs.appendFileSync(text, `${at}  ${step.padEnd(8)}  ${message}\n`);
    fs.appendFileSync(json, `${JSON.stringify({ at, step, message, ...(data ? { data } : {}) })}\n`);
    return at;
  };
}

export function readLog(runsDir) {
  const file = path.join(runsDir, 'night.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
