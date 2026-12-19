import {
  CommandSubagentRunner,
  LocalSandbox,
  SubagentSupervisor,
  FileSubagentSessionStore,
  createShellSubagentProfile
} from '@future-agi/omega-core';
import path from 'node:path';

/**
 * Tirion as an Omega CLI subagent (cookbook 52). Tirion is the only writer of code in this crew.
 * `fail-on-ask` keeps it unattended: anything that needs a human approval is refused, not waited on.
 * Sessions go to runs/subagent-sessions.json so they survive a restart.
 */
export function createTirionWorker({ bin, runsDir, timeoutMs }) {
  const supervisor = new SubagentSupervisor({
    runner: new CommandSubagentRunner({ defaultTimeoutMs: timeoutMs }),
    store: new FileSubagentSessionStore(path.join(runsDir, 'subagent-sessions.json'))
  });
  return {
    /** Run one Tirion turn in `cwd`. `network` lets it reach the npm registry (only the package step needs that). */
    async run({ prompt, cwd, label, network = false }) {
      const profile = createShellSubagentProfile({
        id: `tirion-${label}`,
        name: 'Tirion',
        runtime: 'code-agent',
        command: bin,
        args: ['--prompt', prompt, '--cd', cwd, '--format', 'result-json', '--prompt-permission-mode', 'fail-on-ask', '--quiet', ...(network ? ['--allow-network'] : [])],
        timeoutMs
      });
      const sandbox = new LocalSandbox({ mode: 'local', root: cwd, inheritEnv: true });
      const started = await supervisor.start({ task: prompt, profile, sandbox, parent: { agentId: 'fixer' } });
      const done = await supervisor.wait(started.id);
      const result = done.result;
      return {
        ok: done.status === 'succeeded' && result?.exitCode === 0,
        status: done.status,
        exitCode: result?.exitCode ?? -1,
        summary: parseFinalText(result?.stdout) ?? failureNote(done, result),
        sessionId: done.id
      };
    },
    dispose: () => supervisor.dispose()
  };
}

/** What to keep when Tirion gave no final text: its own summary or error, plus the tail of stderr so a failure is never opaque. */
export function failureNote(done, result) {
  const base = result?.summary ?? done?.error ?? '';
  const stderr = String(result?.stderr ?? '').trim().slice(-600);
  const stdout = String(result?.stdout ?? '').trim().slice(-300);
  return [base, stderr && `stderr: ${stderr}`, !stderr && stdout && `stdout: ${stdout}`].filter(Boolean).join(' | ');
}

/** `--format result-json` prints one JSON object with `final_text` and `outcome.status`. */
export function parseFinalText(stdout) {
  if (!stdout) return undefined;
  const start = stdout.indexOf('{');
  if (start === -1) return undefined;
  try {
    return JSON.parse(stdout.slice(start)).final_text;
  } catch {
    return undefined;
  }
}
