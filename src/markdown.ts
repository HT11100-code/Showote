import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import mark from 'markdown-it-mark';
import taskLists from 'markdown-it-task-lists';
import DOMPurify from 'dompurify';
import { parse as parseYaml } from 'yaml';
import { IMAGE_EXT, type VaultIndex } from './vault';

export interface RenderContext {
  index: VaultIndex;
  /** Path of the note being rendered (for relative links) */
  path: string;
  /** Allow ![[note]] transclusion (disabled inside an embed to avoid loops) */
  allowEmbeds?: boolean;
}

export interface Rendered {
  html: string;
  frontmatter: Record<string, unknown> | null;
}

/* markdown-it's plugin API types are loose; keep these local aliases explicit. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type StateInline = any;
type Tokens = any[];

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function noteHref(path: string, heading?: string): string {
  return `#/n/${encodeURIComponent(path)}${heading ? `?h=${encodeURIComponent(heading)}` : ''}`;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

interface WikiParts {
  target: string;
  alias: string;
  heading: string;
}

export function parseWiki(inner: string): WikiParts {
  let target = inner.replace(/\\\|/g, '|');
  let alias = '';
  const bar = target.indexOf('|');
  if (bar >= 0) {
    alias = target.slice(bar + 1);
    target = target.slice(0, bar);
  }
  let heading = '';
  const hash = target.indexOf('#');
  if (hash >= 0) {
    heading = target.slice(hash + 1).replace(/^\^/, '');
    target = target.slice(0, hash);
  }
  return { target: target.trim(), alias: alias.trim(), heading: heading.trim() };
}

/** Matches [[...]] and ![[...]] links in raw Markdown (used for backlinks and search). */
export const WIKILINK_RE = /!?\[\[([^\]\n]+?)\]\]/g;

function wikilinkRule(state: StateInline, silent: boolean): boolean {
  const src: string = state.src;
  let pos: number = state.pos;
  let embed = false;
  if (src.charCodeAt(pos) === 0x21 /* ! */) {
    if (src.slice(pos + 1, pos + 3) !== '[[') return false;
    embed = true;
    pos++;
  }
  if (src.slice(pos, pos + 2) !== '[[') return false;
  const end = src.indexOf(']]', pos + 2);
  if (end < 0) return false;
  const inner = src.slice(pos + 2, end);
  if (!inner.trim() || inner.includes('\n')) return false;
  if (!silent) {
    const token = state.push(embed ? 'wiki_embed' : 'wikilink', '', 0);
    token.meta = parseWiki(inner);
  }
  state.pos = end + 2;
  return true;
}

const TAG_RE = /^#([\p{L}\p{N}_\-/]+)/u;

function tagRule(state: StateInline, silent: boolean): boolean {
  const src: string = state.src;
  const pos: number = state.pos;
  if (src.charCodeAt(pos) !== 0x23 /* # */) return false;
  if (pos > 0 && !/[\s(（、。,]/.test(src[pos - 1])) return false;
  const m = TAG_RE.exec(src.slice(pos));
  if (!m || /^[\d/]+$/.test(m[1])) return false;
  if (!silent) {
    const token = state.push('tag', '', 0);
    token.content = m[1];
  }
  state.pos += m[0].length;
  return true;
}

/** Inline math: $...$ (Obsidian rules: no space just inside the dollars, no digit right after the closing one) and $$...$$. */
function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const src: string = state.src;
  const start: number = state.pos;
  if (src.charCodeAt(start) !== 0x24 /* $ */) return false;
  const display = src.charCodeAt(start + 1) === 0x24;
  const open = display ? 2 : 1;
  const first = src[start + open];
  if (!first || /\s/.test(first) || first === '$') return false;
  let end = start + open;
  for (;;) {
    end = src.indexOf(display ? '$$' : '$', end);
    if (end < 0) return false;
    if (src[end - 1] === '\\') {
      end++;
      continue;
    }
    if (!display && (/\s/.test(src[end - 1]) || /\d/.test(src[end + 1] ?? ''))) {
      end++;
      continue;
    }
    break;
  }
  if (!silent) {
    const token = state.push(display ? 'math_inline_display' : 'math_inline', '', 0);
    token.content = src.slice(start + open, end);
  }
  state.pos = end + open;
  return true;
}

/** Block math: a paragraph that starts with $$ and ends with $$ (on the same or a later line). */
function mathBlockRule(state: any, startLine: number, endLine: number, silent: boolean): boolean {
  const pos = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  if (state.src.slice(pos, pos + 2) !== '$$') return false;
  const firstLine: string = state.src.slice(pos + 2, max);
  let content = '';
  let next = startLine;
  let found = false;
  if (firstLine.trim().length >= 2 && firstLine.trimEnd().endsWith('$$')) {
    content = firstLine.trimEnd().slice(0, -2);
    found = true;
  } else {
    const lines = [firstLine];
    for (next = startLine + 1; next < endLine; next++) {
      const line: string = state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]);
      if (line.trimEnd().endsWith('$$')) {
        lines.push(line.trimEnd().slice(0, -2));
        found = true;
        break;
      }
      lines.push(line);
    }
    content = lines.join('\n');
  }
  if (!found) return false;
  if (silent) return true;
  state.line = next + 1;
  const token = state.push('math_block', 'div', 0);
  token.block = true;
  token.content = content.trim();
  token.map = [startLine, state.line];
  return true;
}

function createParser(ctx: RenderContext): InstanceType<typeof MarkdownIt> {
  // Obsidian treats a single newline as a line break by default, hence breaks: true.
  const md = new MarkdownIt({ html: true, linkify: true, breaks: true });
  md.use(footnote).use(mark).use(taskLists, { enabled: false, label: true });

  md.inline.ruler.before('link', 'wikilink', wikilinkRule);
  md.inline.ruler.before('link', 'tag', tagRule);
  md.inline.ruler.after('escape', 'math_inline', mathInlineRule);
  md.block.ruler.before('fence', 'math_block', mathBlockRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

  // Math is emitted as placeholders and typeset after sanitizing (see rich.ts), so DOMPurify never sees KaTeX output.
  const mathSpan = (tex: string, display: boolean) =>
    `<span class="math ${display ? 'math-display' : 'math-inline'}" data-tex="${escapeHtml(tex)}">${escapeHtml(display ? `$$${tex}$$` : `$${tex}$`)}</span>`;
  md.renderer.rules.math_inline = (tokens: Tokens, idx: number) => mathSpan(tokens[idx].content, false);
  md.renderer.rules.math_inline_display = (tokens: Tokens, idx: number) => mathSpan(tokens[idx].content, true);
  md.renderer.rules.math_block = (tokens: Tokens, idx: number) =>
    `<div class="math math-block" data-tex="${escapeHtml(tokens[idx].content)}">${escapeHtml(`$$${tokens[idx].content}$$`)}</div>\n`;

  // ```mermaid fences become placeholders rendered later by Mermaid (lazy-loaded).
  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens: Tokens, idx: number, opts: any, env: any, self: any) => {
    const lang = String(tokens[idx].info || '').trim().split(/\s+/)[0].toLowerCase();
    if (lang === 'mermaid') {
      return `<div class="mermaid-block" data-state="pending"><pre class="mermaid-src"><code>${escapeHtml(tokens[idx].content)}</code></pre></div>\n`;
    }
    return defaultFence(tokens, idx, opts, env, self);
  };

  md.renderer.rules.wikilink = (tokens: Tokens, idx: number) => {
    const { target, alias, heading } = tokens[idx].meta as WikiParts;
    const file = target ? ctx.index.resolve(target, ctx.path) : ctx.index.get(ctx.path);
    const label = alias || (target ? target + (heading ? ` > ${heading}` : '') : heading);
    if (!file) return `<span class="unresolved" title="ノートが見つかりません">${escapeHtml(label)}</span>`;
    const cls = file.ext === 'md' ? 'internal' : 'internal attachment';
    return `<a class="${cls}" href="${noteHref(file.path, heading || undefined)}">${escapeHtml(label)}</a>`;
  };

  md.renderer.rules.wiki_embed = (tokens: Tokens, idx: number) => {
    const { target, alias, heading } = tokens[idx].meta as WikiParts;
    const file = ctx.index.resolve(target, ctx.path);
    if (!file) return `<span class="unresolved" title="ファイルが見つかりません">${escapeHtml(target)}</span>`;
    if (IMAGE_EXT.has(file.ext)) {
      const size = /^\d+(x\d+)?$/.test(alias) ? alias : '';
      const [w, h] = size ? size.split('x') : [];
      const alt = size ? file.name : alias || file.name;
      return `<img class="vault-img" data-vault-path="${escapeHtml(file.path)}" alt="${escapeHtml(alt)}"${w ? ` width="${w}"` : ''}${h ? ` height="${h}"` : ''}>`;
    }
    if (file.ext === 'md' && ctx.allowEmbeds !== false) {
      return `<span class="embed-note" data-embed-path="${escapeHtml(file.path)}" data-embed-heading="${escapeHtml(heading)}"></span>`;
    }
    return `<a class="internal attachment" href="${noteHref(file.path)}">${escapeHtml(alias || `${file.name}.${file.ext}`)}</a>`;
  };

  md.renderer.rules.tag = (tokens: Tokens, idx: number) => {
    const tag: string = tokens[idx].content;
    return `<a class="tag" href="#/search?q=${encodeURIComponent(`#${tag}`)}">#${escapeHtml(tag)}</a>`;
  };

  const defaultLinkOpen =
    md.renderer.rules.link_open ?? ((tokens: Tokens, idx: number, opts: any, _env: any, self: any) => self.renderToken(tokens, idx, opts));
  md.renderer.rules.link_open = (tokens: Tokens, idx: number, opts: any, env: any, self: any) => {
    const token = tokens[idx];
    const href: string = token.attrGet('href') || '';
    if (/^https?:/i.test(href)) {
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noopener noreferrer');
    } else if (href.startsWith('#') && !href.startsWith('#/')) {
      token.attrSet('href', noteHref(ctx.path, safeDecode(href.slice(1))));
    } else if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      const [p, h = ''] = href.split('#');
      const file = p ? ctx.index.resolveRelative(p, ctx.path) : ctx.index.get(ctx.path);
      if (file) {
        token.attrSet('href', noteHref(file.path, h ? safeDecode(h) : undefined));
        token.attrJoin('class', 'internal');
      } else {
        token.attrSet('href', '#');
        token.attrJoin('class', 'unresolved');
      }
    }
    return defaultLinkOpen(tokens, idx, opts, env, self);
  };

  const defaultImage = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens: Tokens, idx: number, opts: any, env: any, self: any) => {
    const token = tokens[idx];
    const src: string = token.attrGet('src') || '';
    if (src && !/^[a-z][a-z0-9+.-]*:/i.test(src)) {
      const file = ctx.index.resolveRelative(src, ctx.path);
      const alt = self.renderInlineAsText(token.children ?? [], opts, env);
      if (file) return `<img class="vault-img" data-vault-path="${escapeHtml(file.path)}" alt="${escapeHtml(alt)}">`;
      return `<span class="unresolved">${escapeHtml(alt || src)}</span>`;
    }
    return defaultImage(tokens, idx, opts, env, self);
  };

  return md;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export function splitFrontmatter(src: string): { frontmatter: Record<string, unknown> | null; body: string } {
  const text = src.replace(/^﻿/, '');
  const m = text.match(FRONTMATTER_RE);
  if (!m) return { frontmatter: null, body: text };
  let frontmatter: Record<string, unknown> | null = null;
  try {
    const v = parseYaml(m[1]);
    if (v && typeof v === 'object' && !Array.isArray(v)) frontmatter = v as Record<string, unknown>;
  } catch {
    /* invalid YAML: show the note without properties */
  }
  return { frontmatter, body: text.slice(m[0].length) };
}

/** Extracts the section under a heading (for ![[note#heading]] embeds). */
export function extractSection(body: string, heading: string): string {
  const lines = body.split(/\r?\n/);
  const want = heading.trim().toLowerCase();
  const start = lines.findIndex((l) => {
    const m = l.match(/^(#{1,6})\s+(.*)$/);
    return !!m && m[2].trim().toLowerCase() === want;
  });
  if (start < 0) return body;
  const level = lines[start].match(/^(#+)/)![1].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s/);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** Renders Obsidian-flavoured Markdown to sanitized HTML. */
export function renderMarkdown(src: string, ctx: RenderContext, section?: string): Rendered {
  const { frontmatter, body: rawBody } = splitFrontmatter(src);
  let body = rawBody.replace(/%%[\s\S]*?%%/g, ''); // Obsidian comments
  if (section) body = extractSection(body, section);
  const raw = createParser(ctx).render(body);
  const html = DOMPurify.sanitize(raw, { ADD_ATTR: ['target'] });
  return { html, frontmatter };
}

export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}\-_]/gu, '');
}

const CALLOUT_KIND: Record<string, string> = {
  note: 'blue', info: 'blue', todo: 'blue',
  abstract: 'cyan', summary: 'cyan', tldr: 'cyan',
  tip: 'teal', hint: 'teal', important: 'teal',
  success: 'green', check: 'green', done: 'green',
  question: 'yellow', help: 'yellow', faq: 'yellow',
  warning: 'orange', caution: 'orange', attention: 'orange',
  failure: 'red', fail: 'red', missing: 'red', danger: 'red', error: 'red', bug: 'red',
  example: 'purple',
  quote: 'gray', cite: 'gray',
};

function transformCallout(bq: Element): void {
  const doc = bq.ownerDocument;
  const p = bq.firstElementChild;
  if (!p || p.tagName !== 'P') return;
  const first = p.firstChild;
  if (!first || first.nodeType !== Node.TEXT_NODE) return;
  const m = (first.textContent ?? '').match(/^\s*\[!([\w-]+)\]([+-]?)[ \t]*/);
  if (!m) return;
  const type = m[1].toLowerCase();
  const fold = m[2];
  first.textContent = (first.textContent ?? '').slice(m[0].length);

  // The title runs until the first line break.
  const titleNodes: Node[] = [];
  while (p.firstChild) {
    const n = p.firstChild;
    if (n.nodeName === 'BR') {
      p.removeChild(n);
      break;
    }
    if (n.nodeType === Node.TEXT_NODE) {
      const text = n.textContent ?? '';
      const nl = text.indexOf('\n');
      if (nl >= 0) {
        titleNodes.push(doc.createTextNode(text.slice(0, nl)));
        n.textContent = text.slice(nl + 1);
        break;
      }
    }
    titleNodes.push(n);
    p.removeChild(n);
  }
  while (p.firstChild && p.firstChild.nodeType === Node.TEXT_NODE && !(p.firstChild.textContent ?? '').trim()) {
    p.removeChild(p.firstChild);
  }
  if (!p.textContent?.trim() && !p.querySelector('img,a,span')) p.remove();

  const kind = CALLOUT_KIND[type] ?? 'blue';
  const box = doc.createElement(fold ? 'details' : 'div');
  box.className = `callout callout-${kind}`;
  box.setAttribute('data-callout', type);
  if (fold === '+') box.setAttribute('open', '');
  const title = doc.createElement(fold ? 'summary' : 'div');
  title.className = 'callout-title';
  titleNodes.forEach((n) => title.appendChild(n));
  if (!title.textContent?.trim()) title.textContent = type.charAt(0).toUpperCase() + type.slice(1);
  const content = doc.createElement('div');
  content.className = 'callout-content';
  while (bq.firstChild) content.appendChild(bq.firstChild);
  box.append(title, content);
  bq.replaceWith(box);
}

const FOOTNOTE_HREF = /^#fn(?:ref)?\d+(?::\d+)?$/;

/**
 * Footnote links (#fn1, #fnref1, #fnref1:1) are in-page anchors, but the app's hash router would treat
 * them as routes. Finds the element a footnote link points to within the same rendered note
 * (embeds and canvas cards have their own footnotes with the same ids).
 */
export function footnoteTarget(link: Element): HTMLElement | null {
  const href = link.getAttribute('href') ?? '';
  if (!FOOTNOTE_HREF.test(href)) return null;
  const scope = link.closest('.markdown-body');
  if (!scope) return null;
  const id = href.slice(1);
  return (
    Array.from(scope.querySelectorAll<HTMLElement>('[id]')).find(
      (el) => el.id === id && el.closest('.markdown-body') === scope,
    ) ?? null
  );
}

/** DOM post-processing after the sanitized HTML is inserted: heading anchors and callouts. */
export function enhance(root: HTMLElement): void {
  root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => {
    if (!h.id) h.id = `h-${slugify(h.textContent ?? '')}`;
  });
  // Process innermost blockquotes first so nested callouts work.
  Array.from(root.querySelectorAll('blockquote')).reverse().forEach(transformCallout);
  root.querySelectorAll('table').forEach((t) => {
    if (t.parentElement?.classList.contains('table-wrap')) return;
    const wrap = root.ownerDocument.createElement('div');
    wrap.className = 'table-wrap';
    t.replaceWith(wrap);
    wrap.appendChild(t);
  });
}
