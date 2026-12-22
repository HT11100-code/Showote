import { describe, expect, it } from 'vitest';
import { anchor, autoSides, canvasBounds, canvasColor, edgePath, mountCanvas, parseCanvas } from './canvas';

const sample = JSON.stringify({
  nodes: [
    { id: 'g', type: 'group', x: -50, y: -50, width: 700, height: 400, label: 'Group', color: '4' },
    { id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 100, text: '# Hello' },
    { id: 'b', type: 'file', x: 400, y: 0, width: 200, height: 100, file: 'Notes/x.md' },
    { id: 'c', type: 'link', x: 0, y: 200, width: 200, height: 80, url: 'https://example.com' },
    { id: 'bad', type: 'text', x: 'oops', y: 0, width: 10, height: 10 },
  ],
  edges: [
    { id: 'e1', fromNode: 'a', toNode: 'b', label: 'next' },
    { id: 'e2', fromNode: 'a', fromSide: 'bottom', toNode: 'c', toSide: 'top', toEnd: 'none', color: '1' },
    { id: 'e3', fromNode: 'a', toNode: 'missing' },
  ],
});

describe('parseCanvas', () => {
  it('keeps valid nodes and edges only', () => {
    const d = parseCanvas(sample);
    expect(d.nodes.map((n) => n.id)).toEqual(['g', 'a', 'b', 'c']);
    expect(d.edges.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(d.edges[0].toEnd).toBe('arrow');
    expect(d.edges[1].toEnd).toBe('none');
  });

  it('handles empty and invalid files', () => {
    expect(parseCanvas('')).toEqual({ nodes: [], edges: [] });
    expect(() => parseCanvas('{not json')).toThrow();
  });
});

describe('geometry and colours', () => {
  const d = parseCanvas(sample);
  const a = d.nodes.find((n) => n.id === 'a')!;
  const b = d.nodes.find((n) => n.id === 'b')!;
  const c = d.nodes.find((n) => n.id === 'c')!;

  it('computes padded bounds', () => {
    expect(canvasBounds(d.nodes, 10)).toEqual({ minX: -60, minY: -60, width: 720, height: 420 });
  });

  it('chooses facing sides automatically', () => {
    expect(autoSides(a, b)).toEqual(['right', 'left']);
    expect(autoSides(a, c)).toEqual(['bottom', 'top']);
  });

  it('places anchors on side midpoints and builds a curve', () => {
    expect(anchor(a, 'right')).toEqual({ x: 200, y: 50 });
    expect(anchor(a, 'bottom')).toEqual({ x: 100, y: 100 });
    expect(edgePath({ x: 0, y: 0 }, 'right', { x: 200, y: 0 }, 'left')).toBe('M 0 0 C 80 0, 120 0, 200 0');
  });

  it('accepts only preset or hex colours', () => {
    expect(canvasColor('1')).toBe('#e93147');
    expect(canvasColor('#abc')).toBe('#abc');
    expect(canvasColor('red; background:url(x)')).toBeNull();
    expect(canvasColor(undefined)).toBeNull();
  });
});

describe('mountCanvas', () => {
  it('draws cards, groups and edges', () => {
    const host = document.createElement('div');
    const rendered: string[] = [];
    mountCanvas(host, parseCanvas(sample), {
      renderText: (el, md) => {
        el.textContent = md;
        rendered.push('text');
      },
      renderFile: (el, path) => {
        el.textContent = path;
        rendered.push('file');
      },
    });
    expect(host.querySelectorAll('.canvas-node')).toHaveLength(4);
    expect(host.querySelector('.canvas-group-label')!.textContent).toBe('Group');
    expect(host.querySelectorAll('path.canvas-edge')).toHaveLength(2);
    expect(host.querySelector('.canvas-edge-label')!.textContent).toBe('next');
    expect(host.querySelector('.canvas-url')!.getAttribute('rel')).toContain('noopener');
    expect(rendered.sort()).toEqual(['file', 'text']);
    // Groups are drawn first so they stay behind cards.
    expect(host.querySelector('.canvas-node')!.classList.contains('canvas-group')).toBe(true);
  });
});
