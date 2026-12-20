const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
};

const major = (v) => Number(String(v ?? '0').split('.')[0]) || 0;

/** The key under which a package bump is remembered as attempted, like an issue key for the Scout. */
export const pkgKey = (pkg) => `pkg:${pkg.name}@${pkg.target}`;

/**
 * Choose one package bump. A vulnerable package with a fix wins; otherwise the outdated package
 * with the smallest version jump, so the diff stays easy to review. Bumps already attempted are skipped,
 * so an unmerged pull request is not opened a second time.
 */
export function pickPackage({ audit = {}, outdated = {} }, attempted = []) {
  const skip = new Set(attempted);
  const vulnerable = Object.values(audit.vulnerabilities ?? {})
    .filter((v) => v.isDirect !== false && v.fixAvailable)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((v) => {
      const fixVersion = typeof v.fixAvailable === 'object' ? v.fixAvailable.version : undefined;
      // Without a concrete version Tirion would be told to install "latest", which is not a safe unattended step: skip the pick.
      const target = fixVersion ?? outdated[v.name]?.latest;
      return target && { name: v.name, current: outdated[v.name]?.current, target, reason: `npm audit: ${v.severity} vulnerability` };
    })
    .filter((p) => p && !skip.has(pkgKey(p)));
  if (vulnerable.length > 0) return vulnerable[0];
  const behind = Object.entries(outdated)
    .filter(([, o]) => o.current && o.latest && o.current !== o.latest)
    .map(([name, o]) => ({ name, current: o.current, target: o.latest, jump: major(o.latest) - major(o.current) }))
    .filter((p) => !skip.has(pkgKey(p)))
    .sort((a, b) => a.jump - b.jump || a.name.localeCompare(b.name));
  if (behind.length === 0) return undefined;
  const { name, current, target } = behind[0];
  return { name, current, target, reason: 'npm outdated' };
}

/** Run npm audit and npm outdated in the target repo. Both exit 1 when they find something, so output wins over exit code. */
export async function collectSupply(sh, cwd) {
  const [audit, outdated] = await Promise.all([
    sh('npm', ['audit', '--json'], { cwd }),
    sh('npm', ['outdated', '--json'], { cwd })
  ]);
  return { audit: parse(audit.stdout), outdated: parse(outdated.stdout) };
}
