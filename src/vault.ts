import type { TreeEntry } from './github';

export interface VaultFile {
  path: string;
  sha: string;
  size: number;
  /** File name without extension */
  name: string;
  /** Lower-case extension without dot ('' if none) */
  ext: string;
}

export interface TreeNode {
  name: string;
  path: string;
  children: TreeNode[];
  file?: VaultFile;
}

export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'avif']);
const KNOWN_EXT = new Set([...IMAGE_EXT, 'md', 'pdf', 'canvas', 'mp3', 'mp4', 'm4a', 'wav', 'webm', 'mov', 'txt', 'csv', 'json']);

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
};

export const mimeFor = (ext: string) => MIME[ext] || 'application/octet-stream';

export function splitExt(path: string): { name: string; ext: string } {
  const base = path.split('/').pop() ?? path;
  const i = base.lastIndexOf('.');
  if (i <= 0) return { name: base, ext: '' };
  return { name: base.slice(0, i), ext: base.slice(i + 1).toLowerCase() };
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** Resolves "." and ".." segments and removes empty ones. */
export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

/** Dot-files and dot-folders (.obsidian, .gitignore, .github ...) are not part of the readable vault. */
export const isHidden = (path: string) => path.split('/').some((s) => s.startsWith('.'));

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export class VaultIndex {
  readonly files: VaultFile[];
  readonly notes: VaultFile[];
  private byLowerPath = new Map<string, VaultFile>();

  constructor(entries: TreeEntry[]) {
    this.files = entries.filter((e) => !isHidden(e.path)).map((e) => ({ ...e, ...splitExt(e.path) }));
    this.notes = this.files.filter((f) => f.ext === 'md');
    for (const f of this.files) this.byLowerPath.set(f.path.toLowerCase(), f);
  }

  get(path: string): VaultFile | undefined {
    return this.byLowerPath.get(normalizePath(path).toLowerCase());
  }

  /**
   * Resolves a link target the way Obsidian does:
   * exact path from the vault root, then relative to the current note,
   * then the shortest path whose tail matches the target ("Note" → "any/folder/Note.md").
   */
  resolve(target: string, fromPath = ''): VaultFile | null {
    let t = safeDecode(target.trim().replace(/\\/g, '/')).replace(/^\/+/, '');
    if (!t) return null;
    const { ext } = splitExt(t);
    const candidates = KNOWN_EXT.has(ext) ? [t] : [`${t}.md`, t];

    for (const c of candidates) {
      const exact = this.get(c);
      if (exact) return exact;
      const relative = this.get(`${dirname(fromPath)}/${c}`);
      if (relative) return relative;
    }
    for (const c of candidates) {
      const tail = normalizePath(c).toLowerCase();
      const matches = this.files.filter((f) => {
        const p = f.path.toLowerCase();
        return p === tail || p.endsWith(`/${tail}`);
      });
      if (matches.length) {
        // Prefer the file that shares the most folders with the current note, then the shortest path.
        const from = dirname(fromPath).toLowerCase().split('/').filter(Boolean);
        const shared = (f: VaultFile) => {
          const dirs = dirname(f.path).toLowerCase().split('/').filter(Boolean);
          let n = 0;
          while (n < dirs.length && n < from.length && dirs[n] === from[n]) n++;
          return n;
        };
        matches.sort((a, b) => shared(b) - shared(a) || a.path.length - b.path.length || a.path.localeCompare(b.path));
        return matches[0];
      }
    }
    return null;
  }

  /** Resolves a standard Markdown link (relative path first, then Obsidian-style lookup). */
  resolveRelative(href: string, fromPath: string): VaultFile | null {
    const p = safeDecode(href);
    return this.get(`${dirname(fromPath)}/${p}`) ?? this.resolve(p, fromPath);
  }

  /** Newest note named like a daily note (YYYY-MM-DD). */
  latestDaily(): VaultFile | undefined {
    return this.notes
      .filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f.name))
      .sort((a, b) => b.name.localeCompare(a.name))[0];
  }
}

const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });

/** Builds the sidebar tree from Markdown notes only (attachments are reached through embeds). */
export function buildTree(files: VaultFile[]): TreeNode {
  const root: TreeNode = { name: '', path: '', children: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join('/');
      let child = node.children.find((c) => !c.file && c.path === path);
      if (!child) {
        child = { name: parts[i], path, children: [] };
        node.children.push(child);
      }
      node = child;
    }
    node.children.push({ name: f.name, path: f.path, children: [], file: f });
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => Number(!!a.file) - Number(!!b.file) || collator.compare(a.name, b.name));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}
