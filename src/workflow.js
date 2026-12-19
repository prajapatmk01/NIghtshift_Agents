import fs from 'node:fs';
import path from 'node:path';
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from '@future-agi/omega-core';
import { createDesks } from './desks.js';
import { readLog } from './log.js';
import { buildReport } from './report.js';
import { agentSpecs, factsPrompt, noModelProvider, resilientProvider, usableNarrative } from './agents.js';

/**
 * Tools are the deterministic desks; the Scout and Scribe agents sit between them.
 * Every tool stores its result in the durable state, then returns it to the workflow.
 */
export function createCrewTools({ config, io, log, state, now = () => new Date() }) {
  const desks = createDesks({ config, io, log, state });
  const modelId = (io.model ?? noModelProvider()).id;
  const wrap = (name, description, inputSchema, run) =>
    tool({
      name,
      description,
      inputSchema,
      execute: async (args) => {
        log(name, 'started');
        try {
          const result = (await run({ ...args, model: modelId })) ?? {};
          state.setResult(name, result);
          log(name, 'finished');
          return result;
        } catch (err) {
          log('error', `${name} failed: ${err.message}`);
          throw err;
        }
      }
    });
  const run = { runId: 'string' };
  return [
    wrap('scout_scan', 'Read open SonarQube issues and keep the safe candidates.', run, desks.scoutScan),
    wrap('scout', 'Accept the Scout agent choice if it is a real candidate, else fall back.', { ...run, answer: 'string' }, desks.scoutPick),
    wrap('supply', 'Check npm outdated and npm audit and pick one bump.', run, desks.supply),
    wrap('fixer', 'Hand each chosen change to Tirion and commit the result.', run, desks.fixer),
    wrap('gate', 'Run tests, open a draft PR and read the SonarQube quality gate.', run, desks.gate),
    wrap('closer', 'Retry once on a red gate, and mark the PR ready only on green.', run, desks.closer),
    wrap('scribe_facts', 'Collect the facts the Scribe agent may use.', run, async () => {
      const current = state.load();
      return { prompt: factsPrompt(current.results, current.events) };
    }),
    wrap('scribe', 'Write the morning report, with the Scribe agent narrative when it is usable.', { ...run, narrative: 'string' }, async ({ runId, narrative }) => {
      const usable = usableNarrative(narrative);
      log('scribe', usable ? `narrative by agent (${modelId})` : 'fallback: no usable narrative, using the template report');
      const report = buildReport({ state: state.load(), log: readLog(config.runsDir), now: now().toISOString(), narrative: usable, model: usable ? modelId : undefined });
      const file = path.join(config.runsDir, `report-${String(runId).replace(/[^\w.-]/g, '-')}.md`);
      fs.writeFileSync(file, report);
      log('scribe', `wrote ${path.basename(file)}`);
      return { file, byModel: Boolean(usable) };
    })
  ];
}

/** One linear workflow: a checkpoint is saved after every step. Scout and Supply retry a flaky network once. */
export function crewWorkflow(modelId = noModelProvider().id) {
  const [scoutSpec, scribeSpec] = agentSpecs(modelId);
  const args = { arguments: { runId: '{{input.runId}}' } };
  const retry = { retry: { maxAttempts: 2, backoffMs: 2000 } };
  return defineWorkflow({
    id: 'night-gate',
    name: 'Night Gate',
    steps: [
      inputStep(),
      toolStep('scout_scan', 'scout_scan', { ...args, ...retry }),
      agentStep('scout_agent', scoutSpec, { input: '{{nodes.scout_scan.content.prompt}}' }),
      toolStep('scout', 'scout', { arguments: { runId: '{{input.runId}}', answer: '{{nodes.scout_agent.content}}' } }),
      toolStep('supply', 'supply', { ...args, ...retry }),
      toolStep('fixer', 'fixer', args),
      toolStep('gate', 'gate', args),
      toolStep('closer', 'closer', args),
      toolStep('scribe_facts', 'scribe_facts', args),
      agentStep('scribe_agent', scribeSpec, { input: '{{nodes.scribe_facts.content.prompt}}' }),
      toolStep('scribe', 'scribe', { arguments: { runId: '{{input.runId}}', narrative: '{{nodes.scribe_agent.content}}' } }),
      outputStep('final', { inputFrom: 'nodes.scribe.content' })
    ]
  }).workflow;
}

export function createRunner({ tools, onEvent, model = noModelProvider(), onModelFailure }) {
  const registry = new ToolRegistry();
  for (const definition of tools) registry.register(definition);
  const provider = resilientProvider(model, onModelFailure);
  const runtime = new OmegaRuntime({ tools: registry, providers: new ProviderRegistry().register(provider) });
  return new AgentWorkflowRunner({ runtime, agents: agentSpecs(provider.id), onEvent });
}
