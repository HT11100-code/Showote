import './styles.css';
import { clearConfig, loadConfig, normalizeRepoInput, saveConfig, type Config } from './config';
import { GitHub, GitHubError } from './github';
import * as cache from './cache';
import { buildTree, IMAGE_EXT, mimeFor, VaultIndex, type TreeNode, type VaultFile } from './vault';
import { enhance, escapeHtml, footnoteTarget, noteHref, parseWiki, renderMarkdown, slugify, splitFrontmatter, WIKILINK_RE } from './markdown';
import { renderRich } from './rich';
import { mountCanvas, parseCanvas, type CanvasView } from './canvas';
import { hostingSite, loadPagesCheck, runPagesCheck, type PagesCheckResult } from './pagescheck';

/* ---------- State ---------- */

let config: Config | null = loadConfig();
let gh: GitHub | null = config ? new GitHub(config) : null;
let index: VaultIndex | null = null;
let treeSha = '';
let offline = false;
const texts = new Map<string, string>(); // path -> note text (filled on demand)
let allTextsLoaded = false;
let objectUrls: string[] = [];
let routeToken = 0;
let canvasView: CanvasView | null = null;

/** Notes and canvases are shown in the sidebar; other files are reached through links and embeds. */
const browsable = () => (index ? index.files.filter((f) => f.ext === 'md' || f.ext === 'canvas') : []);

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const main = $('#main');
const treeEl = $('#tree');
const statusEl = $('#status');

const repoKey = () => (config ? `${config.owner}/${config.repo}@${config.branch}` : '');

/* ---------- Status & errors ---------- */

let statusTimer = 0;
function setStatus(text: string, kind: 'info' | 'error' = 'info', sticky = false): void {
  statusEl.textContent = text;
  statusEl.className = `status show ${kind}`;
  clearTimeout(statusTimer);
  if (!sticky) statusTimer = window.setTimeout(() => (statusEl.className = 'status'), 3500);
}

function errorMessage(e: unknown): string {
  if (e instanceof GitHubError) return e.message;
  if (e instanceof TypeError) return 'ネットワークに接続できません。オフラインの可能性があります。';
  return e instanceof Error ? e.message : String(e);
}

/* ---------- GitHub Pages check ---------- */

const alertEl = $('#securityAlert');

/** Shows a persistent warning while other Pages sites share this app's origin. */
function renderPagesAlert(result: PagesCheckResult | null): void {
  if (!result || !result.others.length) {
    alertEl.hidden = true;
    alertEl.replaceChildren();
    return;
  }
  const names = result.others.map((n) => `<code>${escapeHtml(n)}</code>`).join('、');
  alertEl.innerHTML = `
    <div class="security-alert-box">
      <strong>注意：このアカウントでは、Showote 以外にも GitHub Pages で公開しているサイトがあります</strong>
      <p>対象：${names}</p>
      <p>同じアカウントの Pages のサイトは、ブラウザからは同じサイトとして扱われます。そのサイトのスクリプトから、この端末に保存したトークンとノートを読まれるおそれがあります。不要なら、そのリポジトリの Pages を無効にしてください（Settings → Pages）。心当たりがなければ、GitHub でトークンを削除（Revoke）してください。</p>
      <div class="row"><button class="btn" type="button" data-recheck>無効にしたので再確認</button></div>
    </div>`;
  alertEl.hidden = false;
  alertEl.querySelector('[data-recheck]')!.addEventListener('click', async () => {
    const r = await runPagesCheck(true);
    renderPagesAlert(r);
    setStatus(r && !r.others.length ? 'ほかの Pages のサイトは見つかりませんでした' : '確認しました');
  });
}

function describePagesCheck(result: PagesCheckResult | null): { text: string; kind: '' | 'ok' | 'error' } {
  if (!hostingSite(location)) return { text: 'この環境（github.io 以外）では確認しません。', kind: '' };
  if (!result) return { text: 'まだ確認できていません（オフラインの可能性があります）。', kind: '' };
  const when = new Date(result.checkedAt).toLocaleString('ja-JP');
  return result.others.length
    ? { text: `ほかの Pages のサイトがあります：${result.others.join('、')}（${when} に確認）`, kind: 'error' }
    : { text: `ほかの Pages のサイトはありません（${when} に確認）`, kind: 'ok' };
}

/* ---------- Data access ---------- */

async function refreshIndex(): Promise<boolean> {
  if (!gh) return false;
  const tree = await gh.getTree();
  offline = false;
  const changed = tree.sha !== treeSha;
  treeSha = tree.sha;
  cache.saveTree(repoKey(), tree);
  if (changed) {
    index = new VaultIndex(tree.entries);
    texts.clear();
    allTextsLoaded = false;
    renderTree();
  }
  if (tree.truncated) setStatus('ファイル数が多すぎるため、一部のファイルが表示されていません。', 'error', true);
  return changed;
}

/** Loads the file list: cached copy first (instant, works offline), then a fresh copy from GitHub. */
async function ensureIndex(): Promise<void> {
  if (index) return;
  const cached = cache.loadTree(repoKey());
  if (cached) {
    treeSha = cached.sha;
    index = new VaultIndex(cached.entries);
    renderTree();
    refreshIndex()
      .then((changed) => {
        if (changed) void route();
      })
      .catch(() => {
        offline = true;
        setStatus('オフラインです。保存済みのノートを表示しています。');
      });
    return;
  }
  await refreshIndex();
}

async function getBytes(file: VaultFile): Promise<ArrayBuffer> {
  const hit = await cache.getBlob(file.sha);
  if (hit) return hit;
  if (!gh) throw new Error('設定がありません');
  const data = await gh.getBlob(file.sha);
  await cache.putBlob(file.sha, data);
  return data;
}

async function getText(file: VaultFile): Promise<string> {
  const hit = texts.get(file.path);
  if (hit !== undefined) return hit;
  const text = new TextDecoder('utf-8').decode(await getBytes(file));
  texts.set(file.path, text);
  return text;
}

async function getObjectUrl(file: VaultFile): Promise<string> {
  const url = URL.createObjectURL(new Blob([await getBytes(file)], { type: mimeFor(file.ext) }));
  objectUrls.push(url);
  return url;
}

/** Loads every note's text (for full-text search and backlinks). Cached in IndexedDB after the first time. */
async function loadAllTexts(onProgress?: (done: number, total: number) => void): Promise<void> {
  if (!index || allTextsLoaded) return;
  const notes = index.notes;
  let done = 0;
  let next = 0;
  const worker = async () => {
    while (next < notes.length) {
      const f = notes[next++];
      try {
        await getText(f);
      } catch {
        /* skip unreadable files */
      }
      onProgress?.(++done, notes.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  allTextsLoaded = true;
}

/* ---------- Sidebar ---------- */

const ICON_FOLDER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';
const ICON_NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const ICON_CANVAS =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="7" height="6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="14" y="14" width="7" height="6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 7h3a2 2 0 0 1 2 2v5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';

function renderTree(): void {
  if (!index) {
    treeEl.innerHTML = '';
    return;
  }
  const open = cache.getOpenFolders();
  const renderNode = (n: TreeNode): string => {
    if (n.file) {
      const icon = n.file.ext === 'canvas' ? ICON_CANVAS : ICON_NOTE;
      return `<a class="tree-note" href="${noteHref(n.path)}" data-path="${escapeHtml(n.path)}">${icon}<span>${escapeHtml(n.name)}</span></a>`;
    }
    return `<details class="tree-folder" data-folder="${escapeHtml(n.path)}"${open.has(n.path) ? ' open' : ''}>
      <summary>${ICON_FOLDER}<span>${escapeHtml(n.name)}</span></summary>
      <div class="tree-children">${n.children.map(renderNode).join('')}</div>
    </details>`;
  };
  const root = buildTree(browsable());
  treeEl.innerHTML = root.children.length ? root.children.map(renderNode).join('') : '<p class="muted pad">ノートがありません</p>';
  treeEl.querySelectorAll<HTMLDetailsElement>('details.tree-folder').forEach((d) =>
    d.addEventListener('toggle', () => cache.setFolderOpen(d.dataset.folder!, d.open)),
  );
  highlightCurrent();
}

function highlightCurrent(path?: string): void {
  treeEl.querySelectorAll('.tree-note.current').forEach((a) => a.classList.remove('current'));
  if (!path) return;
  const a = Array.from(treeEl.querySelectorAll<HTMLAnchorElement>('.tree-note')).find((x) => x.dataset.path === path);
  if (!a) return;
  a.classList.add('current');
  // Open the folders containing the current note.
  let el = a.parentElement;
  while (el && el !== treeEl) {
    if (el instanceof HTMLDetailsElement && !el.open) {
      el.open = true;
      cache.setFolderOpen(el.dataset.folder!, true);
    }
    el = el.parentElement;
  }
}

function setSidebar(open: boolean): void {
  document.body.classList.toggle('sidebar-open', open);
}

/* ---------- Views ---------- */

function revokeObjectUrls(): void {
  objectUrls.forEach((u) => URL.revokeObjectURL(u));
  objectUrls = [];
}

function setTitle(t: string): void {
  document.title = t ? `${t} - Showote` : 'Showote';
}

function loading(text = '読み込み中…'): void {
  main.innerHTML = `<div class="center muted"><div class="spinner"></div><p>${escapeHtml(text)}</p></div>`;
}

function noteLink(f: VaultFile): string {
  const folder = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
  return `<a class="card-link" href="${noteHref(f.path)}"><span class="card-title">${escapeHtml(f.name)}</span>${
    folder ? `<span class="card-sub">${escapeHtml(folder)}</span>` : ''
  }</a>`;
}

function viewHome(): void {
  setTitle('');
  highlightCurrent();
  if (!index) return;
  const daily = index.latestDaily();
  const recent = cache
    .getRecent()
    .map((p) => index!.get(p))
    .filter((f): f is VaultFile => !!f && (f.ext === 'md' || f.ext === 'canvas'))
    .slice(0, 8);
  const top = buildTree(browsable()).children.filter((n) => !n.file);
  main.innerHTML = `
    <section class="home">
      <h1 class="home-title">${escapeHtml(config!.repo)}</h1>
      <p class="muted">${index.notes.length} ノート${offline ? ' ・ オフライン表示中' : ''}</p>
      ${daily ? `<h2>最新のデイリーノート</h2><div class="cards">${noteLink(daily)}</div>` : ''}
      ${recent.length ? `<h2>最近開いたノート</h2><div class="cards">${recent.map(noteLink).join('')}</div>` : ''}
      ${
        top.length
          ? `<h2>フォルダ</h2><div class="cards">${top
              .map(
                (n) =>
                  `<button class="card-link folder-card" data-folder="${escapeHtml(n.path)}"><span class="card-title">${ICON_FOLDER} ${escapeHtml(n.name)}</span></button>`,
              )
              .join('')}</div>`
          : ''
      }
    </section>`;
  main.querySelectorAll<HTMLButtonElement>('.folder-card').forEach((b) =>
    b.addEventListener('click', () => {
      const d = treeEl.querySelector<HTMLDetailsElement>(`details[data-folder="${CSS.escape(b.dataset.folder!)}"]`);
      if (d) {
        d.open = true;
        cache.setFolderOpen(d.dataset.folder!, true);
      }
      setSidebar(true);
    }),
  );
}

function renderProperties(fm: Record<string, unknown>): string {
  const fmt = (key: string, v: unknown): string => {
    if (Array.isArray(v)) return v.map((x) => fmt(key, x)).join(' ');
    if (v && typeof v === 'object') return `<code>${escapeHtml(JSON.stringify(v))}</code>`;
    const s = v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    if (key === 'tags' || key === 'tag') {
      const tag = s.replace(/^#/, '');
      return tag ? `<a class="tag" href="#/search?q=${encodeURIComponent(`#${tag}`)}">#${escapeHtml(tag)}</a>` : '';
    }
    if (/^https?:\/\//.test(s)) return `<a href="${escapeHtml(s)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s)}</a>`;
    const wiki = s.match(/^\[\[([^\]]+)\]\]$/);
    if (wiki && index) {
      const parts = parseWiki(wiki[1]);
      const f = index.resolve(parts.target);
      if (f) return `<a class="internal" href="${noteHref(f.path)}">${escapeHtml(parts.alias || parts.target)}</a>`;
    }
    return escapeHtml(s);
  };
  const rows = Object.entries(fm)
    .map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${fmt(k, v)}</td></tr>`)
    .join('');
  return rows ? `<details class="props" open><summary>プロパティ</summary><table>${rows}</table></details>` : '';
}

async function fillImages(root: HTMLElement): Promise<void> {
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>('img[data-vault-path]'));
  await Promise.all(
    imgs.map(async (img) => {
      const f = index?.get(img.dataset.vaultPath!);
      if (!f) return;
      try {
        img.src = await getObjectUrl(f);
      } catch {
        img.replaceWith(Object.assign(document.createElement('span'), { className: 'unresolved', textContent: f.name }));
      }
    }),
  );
}

async function fillEmbeds(root: HTMLElement): Promise<void> {
  const embeds = Array.from(root.querySelectorAll<HTMLElement>('.embed-note[data-embed-path]'));
  await Promise.all(
    embeds.map(async (el) => {
      const f = index?.get(el.dataset.embedPath!);
      if (!f || !index) return;
      try {
        const heading = el.dataset.embedHeading || '';
        const { html } = renderMarkdown(await getText(f), { index, path: f.path, allowEmbeds: false }, heading || undefined);
        el.innerHTML = `<a class="embed-title" href="${noteHref(f.path, heading || undefined)}">${escapeHtml(f.name)}${
          heading ? ` › ${escapeHtml(heading)}` : ''
        }</a><div class="embed-body markdown-body">${html}</div>`;
        const body = el.querySelector<HTMLElement>('.embed-body')!;
        enhance(body);
        await Promise.all([fillImages(body), renderRich(body)]);
      } catch {
        el.innerHTML = `<span class="unresolved">${escapeHtml(f.name)}</span>`;
      }
    }),
  );
}

function computeBacklinks(target: VaultFile): { file: VaultFile; snippet: string }[] {
  if (!index) return [];
  const out: { file: VaultFile; snippet: string }[] = [];
  for (const f of index.notes) {
    if (f.path === target.path) continue;
    const text = texts.get(f.path);
    if (!text) continue;
    const lines = text.split(/\r?\n/);
    const hitLine = lines.find((line) => {
      for (const m of line.matchAll(WIKILINK_RE)) {
        const parts = parseWiki(m[1]);
        if (parts.target && index!.resolve(parts.target, f.path)?.path === target.path) return true;
      }
      for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue;
        if (index!.resolveRelative(m[1].split('#')[0], f.path)?.path === target.path) return true;
      }
      return false;
    });
    if (hitLine !== undefined) out.push({ file: f, snippet: hitLine.trim().slice(0, 140) });
  }
  return out;
}

function renderBacklinks(section: HTMLElement, file: VaultFile): void {
  if (!allTextsLoaded) {
    section.innerHTML = `<h2>バックリンク</h2><button class="btn" id="loadBacklinks">このノートへのリンクを探す</button>`;
    section.querySelector('#loadBacklinks')!.addEventListener('click', async () => {
      section.innerHTML = '<h2>バックリンク</h2><p class="muted">全ノートを読み込み中…</p>';
      await loadAllTexts((d, t) => {
        const p = section.querySelector('p');
        if (p) p.textContent = `全ノートを読み込み中… ${d}/${t}`;
      });
      renderBacklinks(section, file);
    });
    return;
  }
  const links = computeBacklinks(file);
  section.innerHTML = `<h2>バックリンク <span class="muted">${links.length}</span></h2>${
    links.length
      ? `<ul class="result-list">${links
          .map(
            (l) =>
              `<li><a href="${noteHref(l.file.path)}">${escapeHtml(l.file.name)}</a><div class="snippet">${escapeHtml(l.snippet)}</div></li>`,
          )
          .join('')}</ul>`
      : '<p class="muted">このノートへのリンクはありません</p>'
  }`;
}

function breadcrumb(path: string): string {
  const parts = path.split('/').slice(0, -1);
  return parts.length ? `<div class="breadcrumb">${parts.map(escapeHtml).join(' <span>/</span> ')}</div>` : '';
}

/** Floating table of contents for notes with two or more headings. */
function renderOutline(article: HTMLElement, body: HTMLElement, file: VaultFile): void {
  const headings = Array.from(body.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')).filter(
    (h) => !h.closest('.embed-note, .callout') && h.textContent?.trim(),
  );
  if (headings.length < 2) return;
  const top = Math.min(...headings.map((h) => Number(h.tagName[1])));
  const items = headings
    .map(
      (h, i) =>
        `<li class="outline-l${Number(h.tagName[1]) - top}"><button type="button" data-i="${i}">${escapeHtml(h.textContent ?? '')}</button></li>`,
    )
    .join('');
  const wrap = document.createElement('div');
  wrap.className = 'outline';
  wrap.innerHTML = `
    <div class="outline-panel" hidden>
      <div class="outline-head">目次</div>
      <ol>${items}</ol>
    </div>
    <button type="button" class="outline-fab" aria-label="目次を開く" aria-expanded="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg><span>目次</span>
    </button>`;
  article.appendChild(wrap);
  const fab = wrap.querySelector<HTMLButtonElement>('.outline-fab')!;
  const panel = wrap.querySelector<HTMLElement>('.outline-panel')!;
  const toggle = (open: boolean) => {
    panel.hidden = !open;
    fab.setAttribute('aria-expanded', String(open));
  };
  fab.addEventListener('click', (e) => {
    e.stopPropagation();
    toggle(!!panel.hidden);
  });
  panel.addEventListener('click', (e) => {
    e.stopPropagation();
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-i]');
    if (!btn) return;
    const h = headings[Number(btn.dataset.i)];
    toggle(false);
    h.scrollIntoView({ block: 'start', behavior: 'smooth' });
    history.replaceState(null, '', noteHref(file.path, h.textContent ?? ''));
  });
  article.addEventListener('click', () => toggle(false));
}

async function viewCanvas(file: VaultFile, token: number): Promise<void> {
  const text = await getText(file);
  if (token !== routeToken || !index) return;
  const data = parseCanvas(text);
  cache.pushRecent(file.path);
  document.body.classList.add('canvas-mode');
  main.innerHTML = `
    <div class="canvas-head">
      ${breadcrumb(file.path)}
      <h1 class="note-title">${escapeHtml(file.name)}</h1>
      <p class="muted canvas-hint">ドラッグで移動・ピンチで拡大縮小（${data.nodes.length} カード）</p>
    </div>
    <div class="canvas-host"></div>`;
  const idx = index;
  const renderNoteInto = (el: HTMLElement, f: VaultFile, heading?: string) => {
    getText(f)
      .then((t) => {
        el.innerHTML = renderMarkdown(t, { index: idx, path: f.path, allowEmbeds: false }, heading).html;
        enhance(el);
        void fillImages(el);
        void renderRich(el);
      })
      .catch(() => (el.textContent = '読み込めませんでした'));
  };
  canvasView = mountCanvas(main.querySelector<HTMLElement>('.canvas-host')!, data, {
    renderText(el, md) {
      el.innerHTML = renderMarkdown(md, { index: idx, path: file.path, allowEmbeds: false }).html;
      enhance(el);
      void fillImages(el);
      void renderRich(el);
    },
    renderFile(el, path, subpath) {
      const f = idx.get(path) ?? idx.resolve(path, file.path);
      if (!f) {
        el.innerHTML = `<span class="unresolved">${escapeHtml(path)}</span>`;
        return;
      }
      if (IMAGE_EXT.has(f.ext)) {
        const img = document.createElement('img');
        img.className = 'canvas-img';
        img.alt = f.name;
        el.appendChild(img);
        getObjectUrl(f)
          .then((u) => (img.src = u))
          .catch(() => {});
        return;
      }
      const heading = subpath?.replace(/^#/, '') || undefined;
      el.innerHTML = `<a class="canvas-file-title" href="${noteHref(f.path, heading)}">${escapeHtml(f.name)}</a>`;
      if (f.ext === 'md') {
        const body = document.createElement('div');
        body.className = 'markdown-body';
        el.appendChild(body);
        renderNoteInto(body, f, heading);
      }
    },
  });
}

async function viewFile(path: string, heading: string, token: number): Promise<void> {
  const file = index?.get(path);
  if (!file || !index) {
    main.innerHTML = `<div class="center"><h2>ファイルが見つかりません</h2><p class="muted">${escapeHtml(path)}</p><p><a href="#/">ホームへ戻る</a></p></div>`;
    return;
  }
  setTitle(file.name);
  highlightCurrent(file.ext === 'md' || file.ext === 'canvas' ? file.path : undefined);
  loading();

  if (file.ext === 'canvas') {
    await viewCanvas(file, token);
    return;
  }

  if (file.ext !== 'md') {
    const url = await getObjectUrl(file);
    if (token !== routeToken) return;
    const body = IMAGE_EXT.has(file.ext)
      ? `<img class="attachment-view" src="${url}" alt="${escapeHtml(file.name)}">`
      : ['mp3', 'm4a', 'wav'].includes(file.ext)
        ? `<audio controls src="${url}"></audio>`
        : ['mp4', 'webm', 'mov'].includes(file.ext)
          ? `<video controls playsinline src="${url}"></video>`
          : `<p><a class="btn" href="${url}" target="_blank" rel="noopener">${escapeHtml(`${file.name}.${file.ext}`)} を開く</a></p>`;
    main.innerHTML = `<article class="note">${breadcrumb(file.path)}<h1 class="note-title">${escapeHtml(file.name)}.${escapeHtml(file.ext)}</h1>${body}</article>`;
    return;
  }

  const text = await getText(file);
  if (token !== routeToken) return;
  cache.pushRecent(file.path);
  const { html, frontmatter } = renderMarkdown(text, { index, path: file.path });
  main.innerHTML = `
    <article class="note">
      ${breadcrumb(file.path)}
      <h1 class="note-title">${escapeHtml(file.name)}</h1>
      ${frontmatter ? renderProperties(frontmatter) : ''}
      <div class="markdown-body">${html}</div>
      <section class="backlinks"></section>
      ${gh ? `<p class="note-foot"><a href="${escapeHtml(gh.webUrl(file.path))}" target="_blank" rel="noopener noreferrer">GitHubで見る</a></p>` : ''}
    </article>`;
  const body = main.querySelector<HTMLElement>('.markdown-body')!;
  enhance(body);
  renderBacklinks(main.querySelector<HTMLElement>('.backlinks')!, file);
  renderOutline(main.querySelector<HTMLElement>('.note')!, body, file);
  await Promise.all([fillImages(body), fillEmbeds(body), renderRich(body)]);
  if (token !== routeToken) return;

  if (heading) {
    const id = `h-${slugify(heading)}`;
    const target = body.querySelector(`#${CSS.escape(id)}`);
    target?.scrollIntoView({ block: 'start' });
  } else {
    window.scrollTo(0, 0);
  }
}

function highlight(text: string, q: string): string {
  if (!q) return escapeHtml(text);
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  let out = '';
  let i = 0;
  for (let j = lower.indexOf(ql); j >= 0; j = lower.indexOf(ql, i)) {
    out += `${escapeHtml(text.slice(i, j))}<mark>${escapeHtml(text.slice(j, j + q.length))}</mark>`;
    i = j + q.length;
  }
  return out + escapeHtml(text.slice(i));
}

function tagsOf(text: string): string[] {
  const { frontmatter, body } = splitFrontmatter(text);
  const tags = new Set<string>();
  const fmTags = frontmatter?.tags ?? frontmatter?.tag;
  const list = Array.isArray(fmTags) ? fmTags : typeof fmTags === 'string' ? fmTags.split(/[,\s]+/) : [];
  list.forEach((t) => t && tags.add(String(t).replace(/^#/, '').toLowerCase()));
  for (const m of body.matchAll(/(?:^|[\s(（、。,])#([\p{L}\p{N}_\-/]+)/gu)) {
    if (!/^[\d/]+$/.test(m[1])) tags.add(m[1].toLowerCase());
  }
  return [...tags];
}

async function viewSearch(query: string, token: number): Promise<void> {
  setTitle('検索');
  highlightCurrent();
  main.innerHTML = `
    <section class="search">
      <form class="search-form" role="search">
        <input id="q" type="search" placeholder="ノート名・本文・#タグ で検索" value="${escapeHtml(query)}" autocomplete="off" enterkeyhint="search">
      </form>
      <p class="muted" id="searchInfo"></p>
      <div id="results"></div>
    </section>`;
  const input = main.querySelector<HTMLInputElement>('#q')!;
  const info = main.querySelector<HTMLElement>('#searchInfo')!;
  const results = main.querySelector<HTMLElement>('#results')!;
  if (!query) input.focus();

  const run = () => {
    if (!index) return;
    const q = input.value.trim();
    if (!q) {
      results.innerHTML = '';
      info.textContent = allTextsLoaded ? '' : '本文の検索には全ノートの読み込みが必要です（2回目以降は保存済み）';
      return;
    }
    if (q.startsWith('#')) {
      const tag = q.slice(1).toLowerCase();
      const hits = index.notes.filter((f) => {
        const t = texts.get(f.path);
        return t !== undefined && tagsOf(t).some((x) => x === tag || x.startsWith(`${tag}/`));
      });
      info.textContent = `タグ #${tag}：${hits.length} 件${allTextsLoaded ? '' : '（読み込み中）'}`;
      results.innerHTML = `<div class="cards">${hits.map(noteLink).join('')}</div>`;
      return;
    }
    const ql = q.toLowerCase();
    const nameHits = index.notes.filter((f) => f.path.toLowerCase().includes(ql));
    const bodyHits: { f: VaultFile; lines: string[] }[] = [];
    for (const f of index.notes) {
      const t = texts.get(f.path);
      if (!t) continue;
      const lines = t.split(/\r?\n/).filter((l) => l.toLowerCase().includes(ql));
      if (lines.length) bodyHits.push({ f, lines });
    }
    info.textContent = `ノート名 ${nameHits.length} 件 ・ 本文 ${bodyHits.length} 件${allTextsLoaded ? '' : '（本文は読み込み中）'}`;
    results.innerHTML = `
      ${nameHits.length ? `<h2>ノート名</h2><div class="cards">${nameHits.slice(0, 50).map(noteLink).join('')}</div>` : ''}
      ${
        bodyHits.length
          ? `<h2>本文</h2><ul class="result-list">${bodyHits
              .slice(0, 100)
              .map(
                ({ f, lines }) =>
                  `<li><a href="${noteHref(f.path)}">${escapeHtml(f.name)}</a>${lines
                    .slice(0, 3)
                    .map((l) => `<div class="snippet">${highlight(l.trim().slice(0, 160), q)}</div>`)
                    .join('')}</li>`,
              )
              .join('')}</ul>`
          : ''
      }`;
  };

  let timer = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      history.replaceState(null, '', `#/search?q=${encodeURIComponent(input.value)}`);
      run();
    }, 200);
  });
  main.querySelector('form')!.addEventListener('submit', (e) => {
    e.preventDefault();
    input.blur();
    run();
  });
  run();
  if (!allTextsLoaded) {
    await loadAllTexts((d, t) => {
      if (token === routeToken) info.textContent = `本文を読み込み中… ${d}/${t}`;
    });
    if (token === routeToken) run();
  }
}

function viewSettings(message = ''): void {
  setTitle('設定');
  highlightCurrent();
  const c = config ?? { owner: '', repo: '', branch: 'main', token: '' };
  main.innerHTML = `
    <section class="settings">
      <h1>設定</h1>
      ${message ? `<p class="notice">${escapeHtml(message)}</p>` : ''}
      <form id="settingsForm" class="form">
        <label>GitHubのユーザー名（owner）<input name="owner" required value="${escapeHtml(c.owner)}" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
        <label>リポジトリ名<input name="repo" required value="${escapeHtml(c.repo)}" placeholder="例: my-vault または owner/my-vault" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
        <label>ブランチ<input name="branch" value="${escapeHtml(c.branch)}" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
        <label>アクセストークン（読み取り専用）
          <input name="token" type="password" value="${escapeHtml(c.token)}" placeholder="github_pat_..." autocapitalize="off" autocomplete="off" spellcheck="false">
        </label>
        <p class="hint">トークンはこの端末のブラウザ内にだけ保存され、GitHub（api.github.com）にだけ送信されます。公開リポジトリなら空欄で使えます。</p>
        <div class="notice">
          <b>このアプリを公開しているGitHubアカウントでは、ほかのサイトを GitHub Pages で公開しないでください。</b>
          同じアカウントの Pages のサイトはブラウザから同じサイトとして扱われ、そのサイトからトークンと保存済みのノートを読まれるおそれがあります。アプリは1日1回この点を自動で確認し、見つかったときは画面の上に警告を出します。
          <p class="pages-check" id="pagesCheck"></p>
          <button class="btn" id="pagesRecheck" type="button">今すぐ確認</button>
        </div>
        <button class="btn primary" type="submit">保存して接続</button>
        <p class="form-result" id="formResult"></p>
      </form>

      <details class="help">
        <summary>トークンの作り方</summary>
        <ol>
          <li>GitHubで <b>Settings → Developer settings → Personal access tokens → Fine-grained tokens</b> を開く</li>
          <li><b>Generate new token</b>。名前は例えば <code>showote-readonly</code>、期限を設定する</li>
          <li><b>Repository access</b>：<b>Only select repositories</b> でノートのリポジトリだけを選ぶ</li>
          <li><b>Permissions → Repository permissions → Contents</b>：<b>Read-only</b>（Metadataは自動でRead-only）</li>
          <li>作成されたトークンを上の欄に貼り付ける</li>
        </ol>
        <p>端末をなくしたときは、GitHubでこのトークンを削除（Revoke）してください。</p>
      </details>

      <h2>データ</h2>
      <div class="row">
        <button class="btn" id="clearCache" type="button">保存済みのノートを削除</button>
        <button class="btn danger" id="resetAll" type="button">設定とデータをすべて削除</button>
      </div>
    </section>`;

  const pagesEl = main.querySelector<HTMLElement>('#pagesCheck')!;
  const showPagesCheck = (r: PagesCheckResult | null) => {
    const d = describePagesCheck(r);
    pagesEl.textContent = d.text;
    pagesEl.className = `pages-check ${d.kind}`;
  };
  showPagesCheck(loadPagesCheck());
  const recheck = main.querySelector<HTMLButtonElement>('#pagesRecheck')!;
  recheck.hidden = !hostingSite(location);
  recheck.addEventListener('click', async () => {
    recheck.disabled = true;
    pagesEl.textContent = '確認しています…';
    const r = await runPagesCheck(true);
    recheck.disabled = false;
    showPagesCheck(r);
    renderPagesAlert(r);
  });

  const form = main.querySelector<HTMLFormElement>('#settingsForm')!;
  const result = main.querySelector<HTMLElement>('#formResult')!;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const { owner, repo } = normalizeRepoInput(String(fd.get('owner')), String(fd.get('repo')));
    const next: Config = {
      owner,
      repo,
      branch: String(fd.get('branch') || '').trim() || 'main',
      token: String(fd.get('token') || '').trim(),
    };
    result.textContent = '接続を確認しています…';
    result.className = 'form-result';
    try {
      const info = await new GitHub(next).checkAccess();
      config = next;
      saveConfig(next);
      gh = new GitHub(next);
      index = null;
      texts.clear();
      allTextsLoaded = false;
      result.textContent = `接続できました：${info.fullName}（${info.isPrivate ? 'プライベート' : '公開'}）`;
      result.className = 'form-result ok';
      setTimeout(() => (location.hash = '#/'), 600);
    } catch (err) {
      result.textContent = errorMessage(err);
      result.className = 'form-result error';
    }
  });
  main.querySelector('#clearCache')!.addEventListener('click', async () => {
    await cache.clearBlobs();
    cache.clearTrees();
    texts.clear();
    allTextsLoaded = false;
    index = null;
    setStatus('保存済みのノートを削除しました');
  });
  main.querySelector('#resetAll')!.addEventListener('click', async () => {
    if (!confirm('トークンを含む設定と、保存済みのノートをすべて削除します。よろしいですか？')) return;
    await cache.clearBlobs();
    cache.clearTrees();
    cache.clearRecent();
    clearConfig();
    localStorage.removeItem('showote.openFolders');
    localStorage.removeItem('showote.pagesCheck');
    config = null;
    gh = null;
    index = null;
    texts.clear();
    allTextsLoaded = false;
    renderTree();
    viewSettings('すべて削除しました。');
  });
}

/* ---------- Router ---------- */

async function route(): Promise<void> {
  const token = ++routeToken;
  canvasView?.destroy();
  canvasView = null;
  document.body.classList.remove('canvas-mode');
  revokeObjectUrls();
  setSidebar(false);
  const hash = location.hash.replace(/^#/, '') || '/';
  const qi = hash.indexOf('?');
  const path = qi >= 0 ? hash.slice(0, qi) : hash;
  const params = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '');

  if (path === '/settings' || !config) {
    viewSettings(config ? '' : 'まず、ノートのあるGitHubリポジトリを設定してください。');
    return;
  }
  try {
    if (!index) loading('ノートの一覧を読み込み中…');
    await ensureIndex();
    if (token !== routeToken) return;
    if (path.startsWith('/n/')) {
      let notePath = path.slice(3);
      try {
        notePath = decodeURIComponent(notePath);
      } catch {
        /* keep raw */
      }
      await viewFile(notePath, params.get('h') ?? '', token);
    } else if (path === '/search') {
      await viewSearch(params.get('q') ?? '', token);
    } else {
      viewHome();
    }
  } catch (e) {
    if (token !== routeToken) return;
    const msg = errorMessage(e);
    main.innerHTML = `<div class="center"><h2>読み込めませんでした</h2><p>${escapeHtml(msg)}</p><p><a class="btn" href="#/settings">設定を開く</a></p></div>`;
  }
}

/* ---------- Wiring ---------- */

$('#menuBtn').addEventListener('click', () => setSidebar(!document.body.classList.contains('sidebar-open')));
$('#backdrop').addEventListener('click', () => setSidebar(false));
$('#searchBtn').addEventListener('click', () => (location.hash = '#/search'));
$('#refreshBtn').addEventListener('click', async () => {
  if (!gh) return;
  const btn = $('#refreshBtn');
  btn.classList.add('spinning');
  try {
    const changed = await refreshIndex();
    setStatus(changed ? '最新の状態に更新しました' : 'すでに最新です');
    if (changed) await route();
  } catch (e) {
    setStatus(errorMessage(e), 'error');
  } finally {
    btn.classList.remove('spinning');
  }
});
// Footnote links scroll within the note instead of changing the route.
document.addEventListener('click', (e) => {
  const link = (e.target as Element | null)?.closest?.('a[href^="#fn"]');
  if (!link) return;
  e.preventDefault();
  footnoteTarget(link)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
});
window.addEventListener('hashchange', route);
window.addEventListener('online', () => setStatus('オンラインに戻りました'));
window.addEventListener('offline', () => setStatus('オフラインです。保存済みのノートだけ表示できます。'));

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

route();
// Show the last known result at once, then refresh it (at most once a day).
renderPagesAlert(hostingSite(location) ? loadPagesCheck() : null);
void runPagesCheck().then(renderPagesAlert);
