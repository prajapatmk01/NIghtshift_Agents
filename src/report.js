const fmtTime = (iso) => (iso ? iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : 'unknown');

/**
 * Build the morning report from the saved run state and the step log. Pure: no I/O.
 * It is meant to be short and honest, and to end with the one thing a person has to decide.
 */
export function buildReport({ state, log = [], now = new Date().toISOString(), narrative, model }) {
  const { scout, supply, fixer, gate, closer } = state.results ?? {};
  const lines = [`# Night Shift report`, '', `Run \`${state.runId ?? 'unknown'}\`, started ${fmtTime(state.startedAt)}, written ${fmtTime(now)}.`, ''];
  const problems = [];

  if (narrative) lines.push('## Summary', '', narrative, '', `_Written by the Scribe agent (${model ?? 'model'}). The sections below come straight from the run state._`, '');

  lines.push('## What each desk did', '');
  if (scout?.issue) {
    lines.push(`- **Scout**: read ${scout.openIssues} open SonarQube issues and picked \`${scout.issue.rule}\` in \`${scout.issue.component}\`${scout.issue.line ? ` line ${scout.issue.line}` : ''}: ${scout.issue.message}${scout.byModel ? ` (chosen by the Scout agent: ${scout.rationale})` : scout.fallback ? ` (agent fallback: ${scout.fallback})` : ''}`);
  } else {
    lines.push(`- **Scout**: ${scout ? `found no safe issue among ${scout.openIssues} open` : 'did not run'}.`);
  }
  if (supply?.pkg) {
    lines.push(`- **Supply**: picked \`${supply.pkg.name}\` ${supply.pkg.current ?? '?'} -> ${supply.pkg.target} (${supply.pkg.reason}).`);
  } else {
    lines.push(`- **Supply**: ${supply ? 'found no package to update' : 'did not run'}.`);
  }
  if (fixer?.changes?.length) {
    for (const c of fixer.changes) {
      lines.push(`- **Fixer** (Tirion, ${c.kind}): ${c.committed ? 'committed a change' : 'committed nothing'}${c.tirionOk ? '' : ', Tirion did not finish cleanly'}.`);
      if (!c.committed) problems.push(`Tirion made no commit for the ${c.kind} change.`);
    }
  } else {
    lines.push(`- **Fixer**: ${fixer ? 'had nothing to fix' : 'did not run'}.`);
  }
  if (gate?.skipped || !gate) {
    lines.push('- **Gate**: skipped, there was no change to check.');
  } else {
    lines.push(`- **Gate**: tests ${gate.tests.ok ? 'passed' : 'failed'}, SonarQube gate ${gate.sonar.status}.`);
  }
  if (closer && !closer.skipped) {
    lines.push(`- **Closer**: ${closer.secondAttempt ? 'needed a second Tirion attempt' : 'needed no second attempt'}; PR #${closer.final.pr.number} ${closer.ready ? 'was marked ready' : 'stayed a draft'}.`);
  } else {
    lines.push('- **Closer**: nothing to close out.');
  }

  lines.push('', '## Stops and restarts', '');
  const events = state.events ?? [];
  const resumes = events.filter((e) => e.kind === 'resumed');
  if (resumes.length === 0) {
    lines.push('The process ran start to finish without a restart.');
  } else {
    for (const r of resumes) {
      lines.push(`- Stopped after ${fmtTime(r.stoppedAfter)}; resumed ${fmtTime(r.at)} from step${r.nextNodes.length > 1 ? 's' : ''} \`${r.nextNodes.join(', ')}\`. Finished steps were not repeated.`);
    }
  }

  lines.push('', '## SonarQube quality gate', '');
  const finalGate = closer?.final?.sonar ?? gate?.sonar;
  lines.push(finalGate ? `${finalGate.status === 'OK' ? 'Passed' : `Not passed (${finalGate.status}${finalGate.failed?.length ? `: ${finalGate.failed.join(', ')}` : ''})`}.` : 'Not checked.');

  if (gate && !gate.skipped && !gate.tests.ok && !(closer?.final?.tests.ok)) problems.push('The tests are still failing on the branch.');
  if (finalGate && finalGate.status === 'TIMEOUT') problems.push('SonarQube did not report a gate in time.');
  const failures = log.filter((l) => l.step === 'error');
  for (const f of failures) problems.push(f.message);

  lines.push('', '## What went wrong', '');
  lines.push(...(problems.length ? problems.map((p) => `- ${p}`) : ['Nothing failed that the crew could see.']));

  lines.push('', '## Waiting on a person', '');
  if (closer?.ready) lines.push(`Review and merge PR #${closer.final.pr.number}: ${closer.final.pr.url}`);
  else if (closer && !closer.skipped) lines.push(`PR #${closer.final.pr.number} is still a draft with a red gate. Decide whether to fix it by hand or close it: ${closer.final.pr.url}`);
  else lines.push('Nothing. The crew had no change to propose tonight.');
  lines.push('');
  return lines.join('\n');
}
