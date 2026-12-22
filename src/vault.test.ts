import { describe, expect, it } from 'vitest';
import { buildTree, normalizePath, VaultIndex } from './vault';

const entries = [
  'Notes/Daily/2026-12-21.md',
  'Notes/Daily/2026-12-22.md',
  'Notes/inbox/HowTo/Editor.md',
  'library/Cloud/Azure概要.md',
  'library/Rule.md',
  'Notes/Rule.md',
  'Notes/attachment/diagram.png',
  '.obsidian/app.json',
  '.gitignore',
].map((path, i) => ({ path, sha: `sha${i}`, size: 10 }));

const index = new VaultIndex(entries);

describe('VaultIndex', () => {
  it('hides dot-files and dot-folders', () => {
    expect(index.files.some((f) => f.path.startsWith('.'))).toBe(false);
    expect(index.notes).toHaveLength(6);
  });

  it('resolves a bare note name anywhere in the vault', () => {
    expect(index.resolve('Azure概要')?.path).toBe('library/Cloud/Azure概要.md');
    expect(index.resolve('editor')?.path).toBe('Notes/inbox/HowTo/Editor.md');
  });

  it('prefers the note nearest the current folder, then the shortest path', () => {
    expect(index.resolve('Rule', 'library/Cloud/Azure概要.md')?.path).toBe('library/Rule.md');
    expect(index.resolve('Rule', 'Notes/Daily/2026-12-22.md')?.path).toBe('Notes/Rule.md');
  });

  it('resolves paths with folders and attachments with extensions', () => {
    expect(index.resolve('Cloud/Azure概要')?.path).toBe('library/Cloud/Azure概要.md');
    expect(index.resolve('diagram.png')?.path).toBe('Notes/attachment/diagram.png');
  });

  it('resolves relative Markdown links and URL-encoded names', () => {
    expect(index.resolveRelative('../Rule.md', 'library/Cloud/Azure概要.md')?.path).toBe('library/Rule.md');
    expect(index.resolveRelative('Azure%E6%A6%82%E8%A6%81.md', 'library/Cloud/x.md')?.path).toBe('library/Cloud/Azure概要.md');
  });

  it('returns null for unknown targets', () => {
    expect(index.resolve('does not exist')).toBeNull();
  });

  it('finds the latest daily note', () => {
    expect(index.latestDaily()?.name).toBe('2026-12-22');
  });
});

describe('helpers', () => {
  it('normalizes paths', () => {
    expect(normalizePath('a/./b/../c//d')).toBe('a/c/d');
  });

  it('builds a sorted tree with folders first', () => {
    const tree = buildTree(index.notes);
    expect(tree.children.map((c) => c.name)).toEqual(['library', 'Notes']);
    const notes = tree.children[1];
    expect(notes.children.map((c) => c.name)).toEqual(['Daily', 'inbox', 'Rule']);
  });
});
