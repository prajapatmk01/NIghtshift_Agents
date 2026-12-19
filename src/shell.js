import { spawn } from 'node:child_process';

const quote = (arg) => (/^[\w./:=@%+,-]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '\\"')}"`);

/**
 * Run a command and collect its output. Never rejects on a non-zero exit: callers decide what a code means
 * (npm audit and npm outdated both exit 1 when they find something).
 */
export function sh(command, args = [], { cwd, env, timeoutMs = 10 * 60_000 } = {}) {
  return new Promise((resolve) => {
    const windows = process.platform === 'win32';
    const child = spawn(windows ? quote(command) : command, windows ? args.map(quote) : args, {
      cwd,
      env: { ...process.env, ...env },
      shell: windows,
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}
