export interface Config {
  owner: string;
  repo: string;
  branch: string;
  /** Fine-grained personal access token with read-only Contents access. Empty for public repos. */
  token: string;
}

const KEY = 'showote.config';

export function loadConfig(): Config | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Partial<Config>;
    if (!c.owner || !c.repo) return null;
    return { owner: c.owner, repo: c.repo, branch: c.branch || 'main', token: c.token || '' };
  } catch {
    return null;
  }
}

export function saveConfig(c: Config): void {
  localStorage.setItem(KEY, JSON.stringify(c));
}

export function clearConfig(): void {
  localStorage.removeItem(KEY);
}

/**
 * Accepts "repo", "owner/repo", "owner/repo.git" or a full GitHub URL in the repo field
 * and returns a normalized owner/repo pair.
 */
export function normalizeRepoInput(ownerInput: string, repoInput: string): { owner: string; repo: string } {
  let owner = ownerInput.trim();
  let repo = repoInput.trim();
  const url = repo.match(/github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (url) {
    owner = url[1];
    repo = url[2];
  } else if (repo.includes('/')) {
    const [o, r] = repo.split('/');
    owner = o.trim() || owner;
    repo = r.trim();
  }
  repo = repo.replace(/\.git$/i, '');
  return { owner, repo };
}
