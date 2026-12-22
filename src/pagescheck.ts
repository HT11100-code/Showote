// Warns when the GitHub account hosting this app publishes other GitHub Pages sites.
// All project sites of an account live on the same origin (https://<owner>.github.io), so any of them
// could read this app's localStorage (token) and IndexedDB (cached notes).
// Only public data is used: the request carries no token.

export interface PagesCheckResult {
  owner: string;
  /** Repositories other than this app that have GitHub Pages enabled */
  others: string[];
  checkedAt: number;
}

const KEY = 'showote.pagesCheck';
const INTERVAL = 24 * 60 * 60 * 1000;

/** Owner and repository of the hosting site, or null when not served from <owner>.github.io (dev, custom domain). */
export function hostingSite(loc: { hostname: string; pathname: string }): { owner: string; repo: string } | null {
  const m = loc.hostname.match(/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.github\.io$/i);
  if (!m) return null;
  const first = loc.pathname.split('/').filter(Boolean)[0] ?? '';
  // A user site (repo "<owner>.github.io") is served from the root.
  const repo = first && !/\.[a-z0-9]+$/i.test(first) ? decodeURIComponent(first) : `${m[1]}.github.io`;
  return { owner: m[1], repo };
}

/** Names of repositories other than the app's own that publish a Pages site. */
export function otherPagesSites(repos: { name: string; has_pages?: boolean }[], appRepo: string): string[] {
  return repos
    .filter((r) => r.has_pages && r.name.toLowerCase() !== appRepo.toLowerCase())
    .map((r) => r.name)
    .sort((a, b) => a.localeCompare(b));
}

export function loadPagesCheck(): PagesCheckResult | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null') as PagesCheckResult | null;
    return v && Array.isArray(v.others) && typeof v.checkedAt === 'number' ? v : null;
  } catch {
    return null;
  }
}

async function fetchRepos(owner: string): Promise<{ name: string; has_pages?: boolean }[]> {
  const all: { name: string; has_pages?: boolean }[] = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(
      `https://api.github.com/users/${encodeURIComponent(owner)}/repos?type=owner&per_page=100&page=${page}`,
      { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store' },
    );
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const batch = (await res.json()) as { name: string; has_pages?: boolean }[];
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

/**
 * Runs the check when it is due (once a day) or when forced, and returns the latest known result.
 * Returns null when the app is not hosted on github.io. Network errors keep the previous result.
 */
export async function runPagesCheck(force = false, loc: Location = location): Promise<PagesCheckResult | null> {
  const site = hostingSite(loc);
  if (!site) return null;
  const prev = loadPagesCheck();
  if (!force && prev && prev.owner === site.owner && Date.now() - prev.checkedAt < INTERVAL) return prev;
  try {
    const result: PagesCheckResult = {
      owner: site.owner,
      others: otherPagesSites(await fetchRepos(site.owner), site.repo),
      checkedAt: Date.now(),
    };
    localStorage.setItem(KEY, JSON.stringify(result));
    return result;
  } catch {
    return prev && prev.owner === site.owner ? prev : null;
  }
}
