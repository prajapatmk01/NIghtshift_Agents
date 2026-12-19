const EFFORT_RE = /^(?:(\d+)h)?\s*(?:(\d+)min)?$/;
const SEVERITY_RANK = { BLOCKER: 5, CRITICAL: 4, MAJOR: 3, MINOR: 2, INFO: 1 };

/** Convert Sonar's effort string ("1h30min", "5min") to minutes. Unknown text counts as a large effort. */
export function effortMinutes(effort) {
  const m = EFFORT_RE.exec((effort ?? '').trim());
  if (!m || (m[1] === undefined && m[2] === undefined)) return 999;
  return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
}

export const issueKey = (issue) => issue.key;

/**
 * Choose one safe issue: a code smell or bug outside tests and fixtures, not a duplication
 * (too big for one small diff), not already attempted. Smallest effort first, then highest severity.
 */
export function rankSafeIssues(issues, attempted = []) {
  const skip = new Set(attempted);
  const candidates = issues.filter((issue) => {
    if (skip.has(issue.key)) return false;
    if (!['CODE_SMELL', 'BUG'].includes(issue.type)) return false;
    if (/(^|[:/])(test|tests)[/]/.test(issue.component ?? '')) return false;
    if (/fixtures?[/]/.test(issue.component ?? '')) return false;
    if (/Duplicat/i.test(issue.rule ?? '')) return false;
    return true;
  });
  candidates.sort((a, b) =>
    effortMinutes(a.effort) - effortMinutes(b.effort) ||
    (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
    a.key.localeCompare(b.key));
  return candidates;
}

/** The single best safe issue, or undefined. */
export function pickSafeIssue(issues, attempted = []) {
  return rankSafeIssues(issues, attempted)[0];
}

function authHeader(token) {
  return { Authorization: `Basic ${Buffer.from(`${token}:`).toString('base64')}` };
}

async function getJson(fetchImpl, url, token) {
  const res = await fetchImpl(url, { headers: authHeader(token) });
  if (!res.ok) throw new Error(`SonarQube ${res.status} for ${url.split('?')[0]}`);
  return res.json();
}

export function createSonarClient({ host, token, projectKey, fetchImpl = fetch }) {
  return {
    async openIssues() {
      const url = `${host}/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=100&branch=main`;
      const body = await getJson(fetchImpl, url, token);
      return (body.issues ?? []).map((i) => ({
        key: i.key, rule: i.rule, type: i.type, severity: i.severity, effort: i.effort,
        component: i.component, line: i.line, message: i.message
      }));
    },
    /** Quality gate of a pull request analysis: 'OK', 'ERROR', or 'PENDING' when no analysis exists yet. */
    async pullRequestGate(pullRequest) {
      const url = `${host}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}&pullRequest=${pullRequest}`;
      const res = await fetchImpl(url, { headers: authHeader(token) });
      if (res.status === 404) return { status: 'PENDING', failed: [] };
      if (!res.ok) throw new Error(`SonarQube ${res.status} for quality gate`);
      const { projectStatus } = await res.json();
      // Before the PR analysis exists SonarQube can answer 200 with status NONE: that still means "not analysed yet".
      if (projectStatus.status === 'NONE') return { status: 'PENDING', failed: [] };
      const failed = (projectStatus.conditions ?? []).filter((c) => c.status === 'ERROR').map((c) => c.metricKey);
      return { status: projectStatus.status, failed };
    }
  };
}
