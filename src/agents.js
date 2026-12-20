import { createProviderFromModel } from '@future-agi/omega-core';

/** What the model wrapper returns instead of throwing, so a model outage never fails a workflow step. */
export const NO_ANSWER = 'NO_MODEL_ANSWER';

export const SCOUT_ID = 'scout';
export const SCRIBE_ID = 'scribe';

export function agentSpecs(modelId) {
  return [
    {
      id: SCOUT_ID,
      name: 'Scout',
      instructions: [
        'You are the Scout of an overnight code-maintenance crew.',
        'You are given a numbered list of CANDIDATES, open SonarQube issues that are already filtered as safe.',
        'Choose the one that can be fixed with the smallest, lowest-risk diff and that is least likely to change behaviour.',
        'Reply with only a JSON object: {"key":"<the key of your choice>","why":"<one short sentence>"}.',
        'The key must be copied exactly from the list. Do not add any other text.'
      ].join(' '),
      model: modelId,
      tools: []
    },
    {
      id: SCRIBE_ID,
      name: 'Scribe',
      instructions: [
        'You are the Scribe of an overnight code-maintenance crew and you write the opening of the morning report.',
        'Write 3 to 5 plain sentences for a developer who has just woken up, using only the FACTS you are given.',
        'Be honest: say what failed or stayed unfinished. Never invent numbers, pull request numbers, file names or outcomes.',
        'End with the one thing that needs a person. Do not use headings or lists.'
      ].join(' '),
      model: modelId,
      tools: []
    }
  ];
}

/** Wrap a provider so a failing call returns NO_ANSWER text instead of an error. The id and every other field stay the same. */
export function resilientProvider(inner, onFailure = () => {}) {
  const wrapped = Object.create(inner);
  wrapped.stream = undefined; // the runtime prefers stream() when it exists; generate() is the one we guard
  wrapped.generate = async (...args) => {
    try {
      return await inner.generate(...args);
    } catch (err) {
      onFailure(err);
      return { content: NO_ANSWER };
    }
  };
  return wrapped;
}

/** A provider that never reaches a model: used when no OMEGA_MODEL is set, so every agent falls back. */
export function noModelProvider() {
  return {
    id: 'no-model',
    supports: ['text'],
    generate: async () => ({ content: NO_ANSWER })
  };
}

/** Build the live provider from OMEGA_MODEL, for example "gemini:gemini-2.5-flash" or "openrouter:openai/gpt-4o-mini". */
export function createModel(config, env = process.env) {
  if (!config.model) return noModelProvider();
  return createProviderFromModel(config.model, {
    ...(config.modelApiKey ? { apiKey: config.modelApiKey } : {}),
    env,
    timeoutMs: 120_000
  });
}

const oneLine = (text = '') => String(text).replace(/\s+/g, ' ').trim();

export function candidatesPrompt(candidates) {
  const lines = candidates.map((c, i) =>
    `${i + 1}. key=${c.key} rule=${c.rule} file=${(c.component ?? '').split(':').slice(1).join(':') || c.component} line=${c.line ?? '?'} effort=${c.effort ?? '?'} severity=${c.severity} message=${oneLine(c.message)}`);
  return `CANDIDATES\n${lines.join('\n')}`;
}

/** Read the Scout's JSON answer. Returns { key, why } or undefined when the answer is unusable. */
export function parseScoutAnswer(answer) {
  if (typeof answer !== 'string' || answer.includes(NO_ANSWER)) return undefined;
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start === -1 || end < start) return undefined;
  try {
    const parsed = JSON.parse(answer.slice(start, end + 1));
    if (typeof parsed.key !== 'string' || parsed.key.length === 0) return undefined;
    return { key: parsed.key, why: oneLine(parsed.why ?? '').slice(0, 300) };
  } catch {
    return undefined;
  }
}

/** Facts for the Scribe: only what the state holds. */
export function factsPrompt(results = {}, events = []) {
  const { scout, supply, fixer, gate, closer } = results;
  const lines = ['FACTS'];
  lines.push(scout?.issue ? `Scout picked issue ${scout.issue.rule} in ${scout.issue.component} (${scout.openIssues} open issues).` : 'Scout found no safe issue.');
  lines.push(supply?.pkg ? `Supply picked ${supply.pkg.name} ${supply.pkg.current ?? '?'} to ${supply.pkg.target}.` : 'Supply found no package to update.');
  lines.push(fixer?.changes?.length
    ? `Fixer: ${fixer.changes.map((c) => `${c.kind} ${c.committed ? 'committed' : 'not committed'}`).join(', ')}.`
    : 'Fixer had nothing to fix.');
  if (gate && !gate.skipped) lines.push(`Gate: tests ${gate.tests.ok ? 'passed' : 'failed'}; SonarQube gate ${gate.sonar.status}.`);
  if (closer && !closer.skipped) lines.push(`Closer: ${closer.secondAttempt ? 'needed a second Tirion attempt' : 'no second attempt'}; pull request ${closer.ready ? 'marked ready' : 'left as a draft'}.`);
  const resumes = events.filter((e) => e.kind === 'resumed').length;
  lines.push(resumes ? `The process was restarted ${resumes} time(s) and resumed from its checkpoint.` : 'The process ran without a restart.');
  return lines.join('\n');
}

/** A Scribe narrative is usable when it is real text of a sensible length. */
export function usableNarrative(text) {
  if (typeof text !== 'string' || text.includes(NO_ANSWER)) return undefined;
  const clean = text.trim();
  return clean.length >= 20 && clean.length <= 1500 ? clean : undefined;
}
