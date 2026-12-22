import { describe, expect, it } from 'vitest';
import { renderMarkdown, enhance } from './markdown';
import { renderMath, renderMermaid, sanitizeSvg } from './rich';
import { VaultIndex } from './vault';

const ctx = { index: new VaultIndex([]), path: 'a.md' };

function dom(md: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = renderMarkdown(md, ctx).html;
  enhance(el);
  return el;
}

describe('math placeholders', () => {
  it('finds inline and block math', () => {
    const el = dom('Energy $E=mc^2$ here.\n\n$$\n\\int_0^1 x\\,dx\n$$');
    expect(el.querySelector<HTMLElement>('.math-inline')!.dataset.tex).toBe('E=mc^2');
    expect(el.querySelector<HTMLElement>('.math-block')!.dataset.tex).toBe('\\int_0^1 x\\,dx');
  });

  it('supports single-line block math and inline $$', () => {
    const el = dom('$$a+b$$\n\ntext $$c$$ end');
    expect(el.querySelector<HTMLElement>('.math-block')!.dataset.tex).toBe('a+b');
    expect(el.querySelector<HTMLElement>('.math-display')!.dataset.tex).toBe('c');
  });

  it('does not treat prices as math', () => {
    const el = dom('It costs $5 and $10 today. Also $ x $ is not math.');
    expect(el.querySelector('.math')).toBeNull();
    expect(el.textContent).toContain('$5 and $10');
  });

  it('ignores dollars inside code', () => {
    const el = dom('`$a$`\n\n```\n$$b$$\n```');
    expect(el.querySelector('.math')).toBeNull();
  });
});

describe('renderMath', () => {
  it('typesets math with KaTeX', async () => {
    const el = dom('$x^2$');
    await renderMath(el);
    const span = el.querySelector<HTMLElement>('.math')!;
    expect(span.dataset.done).toBe('1');
    expect(span.querySelector('.katex')).not.toBeNull();
  });

  it('shows invalid TeX without throwing', async () => {
    const el = dom('$\\frac{1}{$');
    await renderMath(el);
    expect(el.querySelector<HTMLElement>('.math')!.dataset.done).toBe('1');
  });
});

describe('mermaid', () => {
  it('turns mermaid fences into placeholders and keeps other code blocks', () => {
    const el = dom('```mermaid\nflowchart LR\n  A --> B\n```\n\n```js\nlet a = 1\n```');
    const block = el.querySelector<HTMLElement>('.mermaid-block')!;
    expect(block.dataset.state).toBe('pending');
    expect(block.querySelector('code')!.textContent).toContain('A --> B');
    expect(el.querySelector('pre code.language-js')).not.toBeNull();
  });

  it('renders a flowchart to SVG', async () => {
    const el = dom('```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```');
    await renderMermaid(el);
    const block = el.querySelector<HTMLElement>('.mermaid-block')!;
    expect(block.dataset.state).toBe('done');
    expect(block.querySelector('svg')).not.toBeNull();
    expect(block.textContent).toContain('Start');
  }, 30000);

  it('reports invalid diagrams but keeps the source', async () => {
    const el = dom('```mermaid\nthis is not a diagram\n```');
    await renderMermaid(el);
    const block = el.querySelector<HTMLElement>('.mermaid-block')!;
    expect(block.dataset.state).toBe('error');
    expect(block.querySelector('.mermaid-error')).not.toBeNull();
    expect(block.querySelector('code')!.textContent).toContain('not a diagram');
  }, 30000);

  it('strips scripts and handlers from SVG', () => {
    const out = sanitizeSvg('<svg><script>alert(1)</script><g onclick="alert(2)"><text>ok</text></g></svg>');
    expect(out).not.toMatch(/script|onclick/);
    expect(out).toContain('ok');
  });
});
