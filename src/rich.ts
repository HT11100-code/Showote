// Heavy renderers loaded only when a note needs them (KaTeX for math, Mermaid for diagrams).
// Each runs on placeholders produced by markdown.ts after the HTML has been sanitized.
import DOMPurify from 'dompurify';

export async function renderMath(root: HTMLElement): Promise<void> {
  const els = Array.from(root.querySelectorAll<HTMLElement>('.math[data-tex]:not([data-done])'));
  if (!els.length) return;
  const [{ default: katex }] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')]);
  for (const el of els) {
    const display = !el.classList.contains('math-inline');
    try {
      katex.render(el.dataset.tex ?? '', el, {
        displayMode: display,
        throwOnError: false,
        trust: false,
        strict: 'ignore',
        output: 'htmlAndMathml',
      });
    } catch {
      el.classList.add('math-error');
    }
    el.dataset.done = '1';
  }
}

type MermaidApi = typeof import('mermaid').default;
let mermaidPromise: Promise<MermaidApi> | null = null;
let diagramSeq = 0;

function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => {
    // strict: no scripts or click handlers in diagrams; auto: follows prefers-color-scheme.
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'auto' } as Parameters<MermaidApi['initialize']>[0]);
    return mermaid;
  });
  return mermaidPromise;
}

/** Sanitizes Mermaid's SVG as SVG (keeps <style>, drops scripts and event handlers). */
export function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['style'] });
}

export async function renderMermaid(root: HTMLElement): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>('.mermaid-block[data-state="pending"]'));
  if (!blocks.length) return;
  const mermaid = await loadMermaid();
  for (const block of blocks) {
    const src = block.querySelector('code')?.textContent ?? '';
    block.dataset.state = 'rendering';
    try {
      const { svg } = await mermaid.render(`showote-mermaid-${++diagramSeq}`, src);
      block.innerHTML = sanitizeSvg(svg);
      block.dataset.state = 'done';
    } catch (e) {
      // Keep the source visible and say why it could not be drawn.
      block.dataset.state = 'error';
      const note = document.createElement('p');
      note.className = 'mermaid-error';
      note.textContent = `図を表示できませんでした：${e instanceof Error ? e.message.split('\n')[0] : String(e)}`;
      block.prepend(note);
    }
  }
}

export async function renderRich(root: HTMLElement): Promise<void> {
  await Promise.all([renderMath(root).catch(() => {}), renderMermaid(root).catch(() => {})]);
}
