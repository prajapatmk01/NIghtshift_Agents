const API = 'https://api.github.com';
const GRAPHQL = `${API}/graphql`;

/** Minimal GitHub client: open a draft PR, mark it ready, read its state. No gh CLI needed. */
export function createGithubClient({ token, repo, fetchImpl = fetch }) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'night-gate'
  };
  async function call(url, init = {}) {
    const res = await fetchImpl(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
    if (!res.ok) throw new Error(`GitHub ${res.status} for ${init.method ?? 'GET'} ${url.replace(API, '')}`);
    return res.json();
  }
  return {
    async openDraftPr({ head, base, title, body }) {
      const pr = await call(`${API}/repos/${repo}/pulls`, {
        method: 'POST', body: JSON.stringify({ head, base, title, body, draft: true })
      });
      return { number: pr.number, url: pr.html_url, nodeId: pr.node_id };
    },
    async findPr(head) {
      const owner = repo.split('/')[0];
      const list = await call(`${API}/repos/${repo}/pulls?state=open&head=${owner}:${head}`);
      return list[0] ? { number: list[0].number, url: list[0].html_url, nodeId: list[0].node_id } : undefined;
    },
    async markReady(nodeId) {
      const query = 'mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }';
      const out = await call(GRAPHQL, { method: 'POST', body: JSON.stringify({ query, variables: { id: nodeId } }) });
      if (out.errors) throw new Error(`GitHub GraphQL: ${out.errors[0].message}`);
      return out.data.markPullRequestReadyForReview.pullRequest.isDraft === false;
    }
  };
}
