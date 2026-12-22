import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostingSite, loadPagesCheck, otherPagesSites, runPagesCheck } from './pagescheck';

describe('hostingSite', () => {
  it('reads owner and repo from a project site', () => {
    expect(hostingSite({ hostname: 'ht11100-code.github.io', pathname: '/Showote/' })).toEqual({ owner: 'ht11100-code', repo: 'Showote' });
    expect(hostingSite({ hostname: 'ht11100-code.github.io', pathname: '/Showote/index.html' })).toEqual({ owner: 'ht11100-code', repo: 'Showote' });
  });

  it('treats the root as the user site', () => {
    expect(hostingSite({ hostname: 'alice.github.io', pathname: '/' })).toEqual({ owner: 'alice', repo: 'alice.github.io' });
    expect(hostingSite({ hostname: 'alice.github.io', pathname: '/index.html' })).toEqual({ owner: 'alice', repo: 'alice.github.io' });
  });

  it('skips other hosts', () => {
    expect(hostingSite({ hostname: 'localhost', pathname: '/' })).toBeNull();
    expect(hostingSite({ hostname: 'notes.example.com', pathname: '/' })).toBeNull();
    expect(hostingSite({ hostname: 'a.github.io.evil.com', pathname: '/' })).toBeNull();
  });
});

describe('otherPagesSites', () => {
  it('lists Pages sites except the app itself (case-insensitive)', () => {
    const repos = [
      { name: 'Showote', has_pages: true },
      { name: 'blog', has_pages: true },
      { name: 'alice.github.io', has_pages: true },
      { name: 'tools', has_pages: false },
    ];
    expect(otherPagesSites(repos, 'showote')).toEqual(['alice.github.io', 'blog']);
    expect(otherPagesSites([{ name: 'Showote', has_pages: true }], 'Showote')).toEqual([]);
  });
});

describe('runPagesCheck', () => {
  const loc = { hostname: 'alice.github.io', pathname: '/Showote/' } as Location;
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('fetches without a token, stores the result and reuses it within a day', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([{ name: 'Showote', has_pages: true }, { name: 'blog', has_pages: true }])));
    vi.stubGlobal('fetch', fetchMock);
    const r = await runPagesCheck(false, loc);
    expect(r!.others).toEqual(['blog']);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/users/alice/repos');
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
    expect(loadPagesCheck()!.others).toEqual(['blog']);
    await runPagesCheck(false, loc);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await runPagesCheck(true, loc);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the previous result when offline', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([{ name: 'blog', has_pages: true }]))));
    await runPagesCheck(false, loc);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))));
    expect((await runPagesCheck(true, loc))!.others).toEqual(['blog']);
  });

  it('does nothing outside github.io', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runPagesCheck(true, { hostname: 'localhost', pathname: '/' } as Location)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
