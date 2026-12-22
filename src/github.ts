import type { Config } from './config';

export interface TreeEntry {
  path: string;
  sha: string;
  size: number;
}

export interface TreeResult {
  sha: string;
  entries: TreeEntry[];
  truncated: boolean;
}

export class GitHubError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

function explain(status: number, apiMessage: string): string {
  switch (status) {
    case 401:
      return 'トークンが無効か、期限が切れています。設定画面でトークンを確認してください。';
    case 403:
      return /rate limit/i.test(apiMessage)
        ? 'GitHub APIの利用回数の上限に達しました。しばらく待ってから再試行してください。'
        : 'アクセスが拒否されました。トークンの権限（Contents: Read-only）と対象リポジトリを確認してください。';
    case 404:
      return 'リポジトリかブランチが見つかりません。名前と、トークンがこのリポジトリを読めるか確認してください。';
    default:
      return `GitHub APIエラー (${status}): ${apiMessage}`;
  }
}

/**
 * Minimal read-only GitHub REST client. Runs entirely in the browser:
 * the token is sent only to api.github.com.
 */
export class GitHub {
  constructor(private cfg: Config) {}

  private get repoPath(): string {
    return `/repos/${encodeURIComponent(this.cfg.owner)}/${encodeURIComponent(this.cfg.repo)}`;
  }

  private async request(path: string, accept = 'application/vnd.github+json', init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.cfg.token) headers.Authorization = `Bearer ${this.cfg.token}`;
    const res = await fetch(`https://api.github.com${path}`, { ...init, headers });
    if (!res.ok) {
      let message = res.statusText;
      try {
        const body = (await res.json()) as { message?: string };
        if (body.message) message = body.message;
      } catch {
        /* ignore non-JSON bodies */
      }
      throw new GitHubError(res.status, explain(res.status, message));
    }
    return res;
  }

  /** Checks that the repository is reachable with the current settings. */
  async checkAccess(): Promise<{ fullName: string; isPrivate: boolean; defaultBranch: string }> {
    const res = await this.request(this.repoPath, undefined, { cache: 'no-store' });
    const j = (await res.json()) as { full_name: string; private: boolean; default_branch: string };
    return { fullName: j.full_name, isPrivate: j.private, defaultBranch: j.default_branch };
  }

  /** Lists every file in the branch in a single request. */
  async getTree(): Promise<TreeResult> {
    const res = await this.request(
      `${this.repoPath}/git/trees/${encodeURI(this.cfg.branch)}?recursive=1`,
      undefined,
      { cache: 'no-store' },
    );
    const j = (await res.json()) as {
      sha: string;
      truncated: boolean;
      tree: { path: string; type: string; sha: string; size?: number }[];
    };
    return {
      sha: j.sha,
      truncated: j.truncated,
      entries: j.tree.filter((e) => e.type === 'blob').map((e) => ({ path: e.path, sha: e.sha, size: e.size ?? 0 })),
    };
  }

  /** Downloads a file's raw bytes by its blob SHA (content-addressed, so safe to cache forever). */
  async getBlob(sha: string): Promise<ArrayBuffer> {
    const res = await this.request(`${this.repoPath}/git/blobs/${sha}`, 'application/vnd.github.raw+json');
    return res.arrayBuffer();
  }

  webUrl(path: string): string {
    const p = path.split('/').map(encodeURIComponent).join('/');
    return `https://github.com/${encodeURIComponent(this.cfg.owner)}/${encodeURIComponent(this.cfg.repo)}/blob/${encodeURI(this.cfg.branch)}/${p}`;
  }
}
