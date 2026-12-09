// Image occlusion: shapes drawn over a picture, one card per shape (or group of shapes).
//
//   ```occlusion
//   image: Attachments/heart.png
//   mode: hide-all            hide-all: every shape is covered, guess the highlighted one
//   shapes:                   hide-one: only the shape being asked is covered
//     - {shape: rect, x: 0.1, y: 0.2, w: 0.3, h: 0.1, group: 1, label: Aorta}
//     - {shape: ellipse, x: 0.5, y: 0.5, w: 0.2, h: 0.2, group: 2}
//     - {shape: polygon, points: [[0.1, 0.1], [0.3, 0.1], [0.2, 0.3]], group: 2}
//   ```
//
// Coordinates are fractions of the image's width and height, so they don't depend on its size.
// Isomorphic.
import YAML from 'yaml';
import { escapeHtml } from './markdown';

export type OcclusionMode = 'hide-all' | 'hide-one';

export interface OcclusionShape {
  shape: 'rect' | 'ellipse' | 'polygon';
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  points?: [number, number][];
  group?: number;
  label?: string;
}

export interface Occlusion {
  image: string;
  mode: OcclusionMode;
  shapes: OcclusionShape[];
}

const clamp = (n: unknown) => Math.max(0, Math.min(1, Number(n) || 0));

/** Reads an occlusion block's body. Returns null when it has no image or shapes. */
export function parseOcclusion(src: string): Occlusion | null {
  let data: unknown;
  try {
    data = YAML.parse(src);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const image = String(d.image ?? '').trim().replace(/^!?\[\[|\]\]$/g, '');
  const raw = Array.isArray(d.shapes) ? d.shapes : [];
  const shapes: OcclusionShape[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const s = r as Record<string, unknown>;
    const kind = s.shape === 'ellipse' || s.shape === 'polygon' ? s.shape : 'rect';
    const out: OcclusionShape = { shape: kind };
    if (kind === 'polygon') {
      const pts = Array.isArray(s.points) ? s.points.filter((p): p is unknown[] => Array.isArray(p) && p.length >= 2).map((p) => [clamp(p[0]), clamp(p[1])] as [number, number]) : [];
      if (pts.length < 3) continue;
      out.points = pts;
    } else {
      out.x = clamp(s.x);
      out.y = clamp(s.y);
      out.w = clamp(s.w);
      out.h = clamp(s.h);
      if (!out.w || !out.h) continue;
    }
    if (s.group !== undefined && Number.isInteger(Number(s.group)) && Number(s.group) > 0) out.group = Number(s.group);
    if (s.label !== undefined && String(s.label).trim()) out.label = String(s.label).trim();
    shapes.push(out);
  }
  if (!image || !shapes.length) return null;
  return { image, mode: d.mode === 'hide-one' ? 'hide-one' : 'hide-all', shapes };
}

/** Gives every shape a group: its own, or the next free number. */
export function withGroups(o: Occlusion): Occlusion {
  let next = Math.max(0, ...o.shapes.map((s) => s.group ?? 0)) + 1;
  return { ...o, shapes: o.shapes.map((s) => (s.group ? s : { ...s, group: next++ })) };
}

/** The group numbers, each one a card, in order. */
export function occlusionGroups(o: Occlusion): number[] {
  return [...new Set(withGroups(o).shapes.map((s) => s.group!))].sort((a, b) => a - b);
}

/** A short name for a card: its labels, or “Mask N”. */
export function occlusionLabel(o: Occlusion, group: number): string {
  const labels = withGroups(o).shapes.filter((s) => s.group === group && s.label).map((s) => s.label!);
  return labels.length ? [...new Set(labels)].join(', ') : `Mask ${group}`;
}

const round = (n: number) => Math.round(n * 10000) / 10000;

/** The block body, as YAML with one shape per line. */
export function serializeOcclusion(o: Occlusion): string {
  const shape = (s: OcclusionShape) => {
    const parts = [`shape: ${s.shape}`];
    if (s.shape === 'polygon') parts.push(`points: [${(s.points ?? []).map(([x, y]) => `[${round(x)}, ${round(y)}]`).join(', ')}]`);
    else parts.push(`x: ${round(s.x ?? 0)}`, `y: ${round(s.y ?? 0)}`, `w: ${round(s.w ?? 0)}`, `h: ${round(s.h ?? 0)}`);
    if (s.group) parts.push(`group: ${s.group}`);
    if (s.label) parts.push(`label: ${JSON.stringify(s.label)}`);
    return `  - {${parts.join(', ')}}`;
  };
  return [`image: ${JSON.stringify(o.image)}`, `mode: ${o.mode}`, 'shapes:', ...o.shapes.map(shape)].join('\n');
}

/** SVG markup for one shape, in a 0–1 by 0–1 box. */
function shapeSvg(s: OcclusionShape, cls: string): string {
  if (s.shape === 'polygon') return `<polygon class="${cls}" points="${(s.points ?? []).map(([x, y]) => `${round(x)},${round(y)}`).join(' ')}"/>`;
  const x = s.x ?? 0;
  const y = s.y ?? 0;
  const w = s.w ?? 0;
  const h = s.h ?? 0;
  if (s.shape === 'ellipse') return `<ellipse class="${cls}" cx="${round(x + w / 2)}" cy="${round(y + h / 2)}" rx="${round(w / 2)}" ry="${round(h / 2)}"/>`;
  return `<rect class="${cls}" x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}"/>`;
}

/**
 * HTML for one side of the card for `group`: the picture with its masks. The question covers
 * the shapes being asked (highlighted) and, in hide-all mode, every other shape; the answer
 * uncovers the shapes being asked and outlines them.
 */
export function renderOcclusion(o: Occlusion, group: number, side: 'front' | 'back', imageUrl: string): string {
  const shapes = withGroups(o).shapes;
  const masks = shapes
    .map((s) => {
      const target = s.group === group;
      if (target) return shapeSvg(s, side === 'front' ? 'io-mask io-target' : 'io-reveal');
      return o.mode === 'hide-all' ? shapeSvg(s, 'io-mask') : '';
    })
    .join('');
  const label = side === 'back' ? `<figcaption class="io-label">${escapeHtml(occlusionLabel(o, group))}</figcaption>` : '';
  return `<figure class="io"><div class="io-stage"><img class="io-image" src="${escapeHtml(imageUrl)}" alt="" draggable="false"><svg class="io-masks" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">${masks}</svg></div>${label}</figure>`;
}
