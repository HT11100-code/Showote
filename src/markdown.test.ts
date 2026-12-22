import { describe, expect, it } from 'vitest';
import { enhance, extractSection, footnoteTarget, parseWiki, renderMarkdown } from './markdown';
import { VaultIndex } from './vault';

const index = new VaultIndex(
  ['Notes/Daily/2026-12-22.md', 'library/Cloud/Azure概要.md', 'Notes/attachment/pic.png', 'Notes/Rule.md'].map((path, i) => ({
    path,
    sha: `s${i}`,
    size: 1,
  })),
);
const ctx = { index, path: 'Notes/Daily/2026-12-22.md' };

function dom(md: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = renderMarkdown(md, ctx).html;
  enhance(el);
  return el;
}

describe('parseWiki', () => {
  it('splits target, heading and alias', () => {
    expect(parseWiki('Azure概要#料金|料金')).toEqual({ target: 'Azure概要', heading: '料金', alias: '料金' });
    expect(parseWiki('Note#^block')).toEqual({ target: 'Note', heading: 'block', alias: '' });
    expect(parseWiki('a\\|b')).toEqual({ target: 'a', heading: '', alias: 'b' });
  });
});

describe('renderMarkdown', () => {
  it('renders resolved and unresolved wikilinks', () => {
    const el = dom('See [[Azure概要|Azure]] and [[Missing]].');
    const a = el.querySelector('a.internal')!;
    expect(a.textContent).toBe('Azure');
    expect(a.getAttribute('href')).toBe(`#/n/${encodeURIComponent('library/Cloud/Azure概要.md')}`);
    expect(el.querySelector('.unresolved')!.textContent).toBe('Missing');
  });

  it('links to headings', () => {
    const a = dom('[[Azure概要#料金モデル]]').querySelector('a')!;
    expect(a.getAttribute('href')).toContain('?h=');
    expect(a.textContent).toBe('Azure概要 > 料金モデル');
  });

  it('turns image embeds into vault images with size', () => {
    const img = dom('![[pic.png|300]]').querySelector('img')!;
    expect(img.dataset.vaultPath).toBe('Notes/attachment/pic.png');
    expect(img.getAttribute('width')).toBe('300');
  });

  it('marks note embeds for transclusion', () => {
    const el = dom('![[Rule]]');
    expect(el.querySelector<HTMLElement>('.embed-note')!.dataset.embedPath).toBe('Notes/Rule.md');
  });

  it('resolves relative markdown links and images', () => {
    const el = dom('[rule](../Rule.md) ![x](../attachment/pic.png)');
    expect(el.querySelector('a')!.getAttribute('href')).toBe(`#/n/${encodeURIComponent('Notes/Rule.md')}`);
    expect(el.querySelector('img')!.dataset.vaultPath).toBe('Notes/attachment/pic.png');
  });

  it('renders tags but not headings or numbers', () => {
    const el = dom('# Title\n\nwork #project/azure and #123 here');
    expect(el.querySelector('h1')!.textContent).toBe('Title');
    const tags = Array.from(el.querySelectorAll('.tag')).map((t) => t.textContent);
    expect(tags).toEqual(['#project/azure']);
  });

  it('parses frontmatter and strips comments', () => {
    const r = renderMarkdown('---\ntags:\n  - inbox\ndate: 2026-12-22\n---\nBody %%secret%% text', ctx);
    expect(r.frontmatter).toMatchObject({ tags: ['inbox'] });
    expect(r.html).toContain('Body');
    expect(r.html).not.toContain('secret');
  });

  it('renders callouts, including foldable ones', () => {
    const el = dom('> [!warning] Careful\n> Body text\n\n> [!tip]- Hidden\n> More');
    const warn = el.querySelector('.callout-orange')!;
    expect(warn.querySelector('.callout-title')!.textContent).toBe('Careful');
    expect(warn.querySelector('.callout-content')!.textContent).toContain('Body text');
    const tip = el.querySelector('details.callout')!;
    expect(tip.querySelector('summary')!.textContent).toBe('Hidden');
    expect(tip.hasAttribute('open')).toBe(false);
  });

  it('renders task lists, highlights and tables', () => {
    const el = dom('- [x] done\n- [ ] todo\n\n==hi==\n\n| a | b |\n|---|---|\n| 1 | 2 |');
    expect(el.querySelectorAll('input[type=checkbox]')).toHaveLength(2);
    expect(el.querySelector('mark')!.textContent).toBe('hi');
    expect(el.querySelector('.table-wrap table')).not.toBeNull();
  });

  it('sanitizes dangerous HTML', () => {
    const r = renderMarkdown('<img src=x onerror="alert(1)"><script>alert(2)</script>[x](javascript:alert(3))', ctx);
    expect(r.html).not.toMatch(/onerror|<script|href="javascript:/i);
  });

  it('opens external links in a new tab', () => {
    const a = dom('[site](https://example.com)').querySelector('a')!;
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
  });
});

describe('extractSection', () => {
  it('returns the section under a heading', () => {
    const body = '# A\na\n## B\nb\n### C\nc\n## D\nd';
    expect(extractSection(body, 'B')).toBe('## B\nb\n### C\nc');
  });

  it('finds footnote targets within the same note only', () => {
    const outer = document.createElement('div');
    outer.className = 'markdown-body';
    outer.innerHTML = renderMarkdown('a[^1] b[^1]\n\n![[x]]\n\n[^1]: note', ctx).html;
    const embed = document.createElement('div');
    embed.className = 'markdown-body';
    embed.innerHTML = renderMarkdown('c[^1]\n\n[^1]: embedded', ctx).html;
    outer.prepend(embed);
    const refs = outer.querySelectorAll(':scope > p a[href="#fn1"]');
    expect(footnoteTarget(refs[0])!.textContent).toContain('note');
    expect(footnoteTarget(embed.querySelector('a[href="#fn1"]')!)!.textContent).toContain('embedded');
    const back = outer.querySelector(':scope > section a[href="#fnref1:1"]')!;
    expect(footnoteTarget(back)!.id).toBe('fnref1:1');
    const other = document.createElement('a');
    other.setAttribute('href', '#/n/x');
    expect(footnoteTarget(other)).toBeNull();
  });
});
