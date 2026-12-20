// Live check of the two model agents: node --env-file=.env scripts/agents-check.mjs [--bad-key]
// Runs the real Scout and Scribe agents on made-up candidates and facts. No GitHub, Sonar or target repo is touched.
// With --bad-key the key is replaced by a wrong one, to prove the fallbacks. Never prints a key.
import { agentStep, defineWorkflow, inputStep, outputStep } from '@future-agi/omega-core';
import { loadConfig } from '../src/config.js';
import { agentSpecs, candidatesPrompt, createModel, factsPrompt, parseScoutAnswer, usableNarrative } from '../src/agents.js';
import { createRunner } from '../src/workflow.js';

const bad = process.argv.includes('--bad-key');
const config = loadConfig();
if (bad) config.modelApiKey = 'xai-this-key-is-deliberately-wrong';
const model = createModel(config);
console.log(`model: ${model.id}${bad ? ' (deliberately bad key)' : ''}`);

const failures = [];
const runner = createRunner({ tools: [], model, onModelFailure: (err) => failures.push(String(err.message).slice(0, 160)) });
const candidates = [
  { key: 'AAA-1', rule: 'javascript:S1481', component: 'p:src/helpers.js', line: 12, effort: '5min', severity: 'MINOR', message: 'Remove the unused local variable "tmp".' },
  { key: 'AAA-2', rule: 'javascript:S1066', component: 'p:src/legacy.js', line: 30, effort: '2min', severity: 'MAJOR', message: 'Merge this if statement with the enclosing one.' }
];
const facts = factsPrompt({
  scout: { issue: candidates[0], openIssues: 12 },
  supply: { pkg: { name: 'minimist', current: '1.2.0', target: '1.2.8' } },
  fixer: { changes: [{ kind: 'issue', committed: true }, { kind: 'package', committed: true }] },
  gate: { tests: { ok: true }, sonar: { status: 'OK' } },
  closer: { ready: true }
}, []);

const [scoutSpec, scribeSpec] = agentSpecs(model.id);
const workflow = defineWorkflow({
  id: 'agents-check',
  name: 'Agents check',
  steps: [
    inputStep(),
    agentStep('scout_agent', scoutSpec, { input: candidatesPrompt(candidates) }),
    agentStep('scribe_agent', scribeSpec, { input: facts }),
    outputStep('final', { inputFrom: 'nodes' })
  ]
}).workflow;

const out = await runner.run(workflow, { input: { runId: 'agents-check' } });
const nodes = out.output ?? {};
const scoutText = nodes.scout_agent?.content;
const scribeText = nodes.scribe_agent?.content;
const pick = parseScoutAnswer(scoutText);
const narrative = usableNarrative(scribeText);
console.log(`workflow status: ${out.status}`);
console.log(`Scout raw answer: ${JSON.stringify(scoutText)}`);
console.log(pick && candidates.some((c) => c.key === pick.key) ? `Scout accepted: ${pick.key} - ${pick.why}` : 'Scout fallback: no usable pick, the best-ranked candidate would be used');
console.log(narrative ? `Scribe narrative accepted:\n${narrative}` : 'Scribe fallback: no usable narrative, the template report would be used');
console.log(failures.length ? `model failures reported: ${failures.length} (first: ${failures[0]})` : 'model failures reported: 0');
process.exit(out.status === 'succeeded' ? 0 : 1);
