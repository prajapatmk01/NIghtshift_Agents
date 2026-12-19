import path from 'node:path';

/** Read crew settings from an env-like object. Nothing here touches the network. */
export function loadConfig(env = process.env, cwd = process.cwd()) {
  const targetDir = path.resolve(cwd, env.TARGET_DIR ?? '../nightshift-target');
  return {
    cwd,
    targetDir,
    runsDir: path.resolve(cwd, env.RUNS_DIR ?? 'runs'),
    sonarHost: env.SONAR_HOST ?? 'https://sonarcloud.io',
    sonarToken: env.SONAR_TOKEN ?? '',
    sonarProjectKey: env.SONAR_PROJECT_KEY ?? '',
    githubToken: env.GITHUB_TOKEN ?? '',
    githubRepo: env.GITHUB_REPO ?? '', // owner/name of the target repo
    baseBranch: env.BASE_BRANCH ?? 'main',
    model: env.OMEGA_MODEL ?? '', // e.g. gemini:gemini-2.5-flash; empty means no model, agents fall back
    modelApiKey: env.OMEGA_MODEL_API_KEY ?? '',
    tirionBin: env.TIRION_BIN ?? 'tirion',
    tirionTimeoutMs: Number(env.TIRION_TIMEOUT_MS ?? 15 * 60_000),
    gateWaitMs: Number(env.GATE_WAIT_MS ?? 15 * 60_000),
    gatePollMs: Number(env.GATE_POLL_MS ?? 20_000)
  };
}

/** Names of settings that must be present for a live (non-test) run. */
export function missingSettings(config) {
  const need = {
    SONAR_TOKEN: config.sonarToken,
    SONAR_PROJECT_KEY: config.sonarProjectKey,
    GITHUB_TOKEN: config.githubToken,
    GITHUB_REPO: config.githubRepo
  };
  return Object.entries(need).filter(([, v]) => !v).map(([k]) => k);
}
