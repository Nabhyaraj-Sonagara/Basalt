import { useEffect, useRef, useState } from 'react';
import { Button, Select } from '@basalt/ui';
import { extOf, occlusionGroups, serializeOcclusion, withGroups, type Occlusion, type OcclusionMode, type OcclusionShape } from '@basalt/core/browser';
import { api, createNote, errorToast, openPath, openReview } from '../lib/actions';
import { getState, setState, toast, useStore } from '../lib/store';

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);
type Tool = 'rect' | 'ellipse' | 'polygon' | 'select';
const TOOLS: { tool: Tool; label: string; key: string }[] = [
  { tool: 'rect', label: 'Rectangle', key: 'R' },
  { tool: 'ellipse', label: 'Ellipse', key: 'E' },
  { tool: 'polygon', label: 'Polygon', key: 'P' },
  { tool: 'select', label: 'Select', key: 'S' },
];

const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** The image occlusion block, fenced, ready to go in a note. */
export function occlusionBlock(o: Occlusion): string {
  return `\`\`\`occlusion\n${serializeOcclusion(withGroups(o))}\n\`\`\``;
}

function shapeEl(s: OcclusionShape, cls: string, key: number | string, onDown?: (e: React.PointerEvent) => void) {
  if (s.shape === 'polygon') return <polygon key={key} className={cls} points={(s.points ?? []).map(([x, y]) => `${x},${y}`).join(' ')} onPointerDown={onDown} />;
  const x = s.x ?? 0;
  const y = s.y ?? 0;
  const w = s.w ?? 0;
  const h = s.h ?? 0;
  if (s.shape === 'ellipse') return <ellipse key={key} className={cls} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} onPointerDown={onDown} />;
  return <rect key={key} className={cls} x={x} y={y} width={w} height={h} onPointerDown={onDown} />;
}

function moved(s: OcclusionShape, dx: number, dy: number): OcclusionShape {
  if (s.shape === 'polygon') return { ...s, points: (s.points ?? []).map(([x, y]) => [clamp(x + dx), clamp(y + dy)]) };
  return { ...s, x: clamp((s.x ?? 0) + dx), y: clamp((s.y ?? 0) + dy) };
}

/**
 * Draws masks over a picture for image occlusion cards. Opens for the current note (the block
 * goes under “Flashcards”), for a new note, or to edit a block that is already in a note.
 */
export function OcclusionDialog() {
  const open = useStore((s) => s.occlusion);
  const files = useStore((s) => s.hive?.files);
  const [image, setImage] = useState('');
  const [mode, setMode] = useState<OcclusionMode>('hide-all');
  const [shapes, setShapes] = useState<OcclusionShape[]>([]);
  const [tool, setTool] = useState<Tool>('rect');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [draft, setDraft] = useState<OcclusionShape | null>(null);
  const [saving, setSaving] = useState(false);
  const stage = useRef<SVGSVGElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const drag = useRef<{ kind: 'draw'; x: number; y: number } | { kind: 'move'; x: number; y: number; base: OcclusionShape[] } | null>(null);

  const [openedWith, setOpenedWith] = useState(open);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setImage(open.data?.image ?? '');
      setMode(open.data?.mode ?? 'hide-all');
      setShapes(open.data ? withGroups(open.data).shapes : []);
      setTool('rect');
      setSelected(new Set());
      setDraft(null);
      setSaving(false);
    }
  }

  const point = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = stage.current!.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)];
  };

  const finishPolygon = () => {
    if (draft?.shape === 'polygon' && (draft.points?.length ?? 0) >= 3) {
      setShapes((ss) => [...ss, draft]);
      setSelected(new Set([shapes.length]));
    }
    setDraft(null);
  };

  const removeSelected = () => {
    setShapes((ss) => ss.filter((_, i) => !selected.has(i)));
    setSelected(new Set());
  };

  // Keys: tool letters, Delete removes, Enter closes a polygon, Escape drops a half-drawn shape.
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      if (e.key === 'Escape' && draft) {
        e.preventDefault();
        e.stopPropagation();
        setDraft(null);
        return;
      }
      if (e.key === 'Enter' && draft) return finishPolygon();
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size) {
        e.preventDefault();
        return removeSelected();
      }
      const t = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
      if (t && !e.metaKey && !e.ctrlKey && !e.altKey) setTool(t.tool);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  });

  if (!open) return null;
  const images = (files ?? []).filter((f) => f.kind === 'file' && IMAGE.has(extOf(f.path))).map((f) => f.path).sort();
  const imagePath = image ? (getState().resolver.resolve(image, open.path ?? '') ?? image) : '';
  const data: Occlusion = { image, mode, shapes };
  const cards = shapes.length ? occlusionGroups(data).length : 0;
  const sel = [...selected].map((i) => shapes[i]).filter(Boolean);
  const close = () => setState({ occlusion: null });

  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const [x, y] = point(e);
    if (tool === 'select') {
      setSelected(new Set());
      return;
    }
    if (tool === 'polygon') {
      const pts = draft?.points ?? [];
      // Clicking near the first point closes the shape.
      if (pts.length >= 3 && Math.hypot(pts[0][0] - x, pts[0][1] - y) < 0.02) return finishPolygon();
      setDraft({ shape: 'polygon', points: [...pts, [x, y]] });
      return;
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { kind: 'draw', x, y };
    setDraft({ shape: tool, x, y, w: 0, h: 0 });
  };
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = point(e);
    if (d.kind === 'draw') setDraft({ shape: tool as 'rect' | 'ellipse', x: Math.min(d.x, x), y: Math.min(d.y, y), w: Math.abs(x - d.x), h: Math.abs(y - d.y) });
    else setShapes(d.base.map((s, i) => (selected.has(i) ? moved(s, x - d.x, y - d.y) : s)));
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'draw' && draft && draft.shape !== 'polygon') {
      if ((draft.w ?? 0) > 0.01 && (draft.h ?? 0) > 0.01) {
        setShapes((ss) => [...ss, draft]);
        setSelected(new Set([shapes.length]));
      }
      setDraft(null);
    }
  };
  const pickShape = (i: number) => (e: React.PointerEvent) => {
    if (tool !== 'select') return;
    e.stopPropagation();
    const next = e.shiftKey ? new Set(selected) : selected.has(i) ? new Set(selected) : new Set<number>();
    if (e.shiftKey && next.has(i)) next.delete(i);
    else next.add(i);
    setSelected(next);
    const [x, y] = point(e);
    drag.current = { kind: 'move', x, y, base: shapes };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };

  const group = () => {
    const g = Math.min(...sel.map((s) => s.group ?? Infinity));
    const target = Number.isFinite(g) ? g : Math.max(0, ...shapes.map((s) => s.group ?? 0)) + 1;
    setShapes((ss) => ss.map((s, i) => (selected.has(i) ? { ...s, group: target } : s)));
  };
  const ungroup = () => {
    let next = Math.max(0, ...shapes.map((s) => s.group ?? 0)) + 1;
    setShapes((ss) => ss.map((s, i) => (selected.has(i) ? { ...s, group: next++ } : s)));
  };
  const setLabel = (label: string) => setShapes((ss) => ss.map((s, i) => (selected.has(i) ? { ...s, label: label || undefined } : s)));

  const choose = async (file: File | undefined) => {
    if (!file) return;
    try {
      const path = await api().hive.saveAttachment(file.name, new Uint8Array(await file.arrayBuffer()));
      setImage(path);
    } catch (e) {
      errorToast("Couldn't add the picture", e);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const block = occlusionBlock(data);
      let path = open.path;
      if (path && open.line !== undefined && open.endLine !== undefined) {
        const text = await api().hive.read(path);
        const lines = text.split('\n');
        lines.splice(open.line, open.endLine - open.line + 1, ...block.split('\n'));
        await api().hive.write(path, lines.join('\n'));
      } else if (path) {
        await api().review.addCards(path, [block]);
      } else {
        const name = (image.split('/').pop() ?? 'Picture').replace(/\.[^.]+$/, '');
        path = (await createNote(`${name} occlusion`, { text: `---\ntags: [cards]\n---\n\n${block}\n` })) ?? undefined;
        if (path) openPath(path);
      }
      setState({ occlusion: null });
      toast(
        { tone: 'success', title: open.line !== undefined ? 'Image occlusion saved' : `Added ${cards} image occlusion card${cards === 1 ? '' : 's'}`, action: { label: 'Study', onClick: () => openReview() } },
        4000,
      );
    } catch (e) {
      errorToast("Couldn't save the image occlusion", e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === 'Escape' && !draft && close()}>
      <div className="dialog dialog-wide dialog-occlusion" role="dialog" aria-label="Image occlusion">
        <h2>{open.line !== undefined ? 'Edit image occlusion' : 'Image occlusion'}</h2>
        <div className="dialog-row">
          <label className="dialog-field io-picture">
            Picture
            <Select
              aria-label="Picture"
              value={imagePath}
              onChange={(e) => setImage(e.target.value)}
              options={[{ value: '', label: 'Choose a picture…' }, ...images.map((p) => ({ value: p, label: p })), ...(imagePath && !images.includes(imagePath) ? [{ value: imagePath, label: imagePath }] : [])]}
            />
          </label>
          <Button size="sm" variant="quiet" className="io-upload" onClick={() => fileInput.current?.click()}>
            From your computer…
          </Button>
          <input ref={fileInput} type="file" accept="image/*" hidden onChange={(e) => void choose(e.target.files?.[0])} />
          <label className="dialog-field">
            Cards
            <Select
              aria-label="Cards"
              value={mode}
              onChange={(e) => setMode(e.target.value as OcclusionMode)}
              options={[
                { value: 'hide-all', label: 'Hide all, guess one' },
                { value: 'hide-one', label: 'Hide one, guess one' },
              ]}
            />
          </label>
        </div>
        {imagePath ? (
          <>
            <div className="io-toolbar" role="toolbar" aria-label="Drawing tools">
              {TOOLS.map((t) => (
                <button key={t.tool} className={`io-tool${tool === t.tool ? ' on' : ''}`} aria-pressed={tool === t.tool} onClick={() => setTool(t.tool)}>
                  {t.label} <kbd>{t.key}</kbd>
                </button>
              ))}
              <span className="io-spacer" />
              <Button size="sm" variant="quiet" disabled={sel.length < 2} onClick={group}>
                Group
              </Button>
              <Button size="sm" variant="quiet" disabled={!sel.length} onClick={ungroup}>
                Ungroup
              </Button>
              <Button size="sm" variant="quiet" disabled={!sel.length} onClick={removeSelected}>
                Delete
              </Button>
            </div>
            <div className="io-editor">
              <div className="io-stage">
                <img className="io-image" src={window.basalt.hive.fileUrl(imagePath)} alt="" draggable={false} />
                <svg
                  ref={stage}
                  className={`io-masks io-edit tool-${tool}`}
                  viewBox="0 0 1 1"
                  preserveAspectRatio="none"
                  onPointerDown={down}
                  onPointerMove={move}
                  onPointerUp={up}
                  onDoubleClick={finishPolygon}
                  aria-label="Picture with masks"
                >
                  {shapes.map((s, i) => shapeEl(s, `io-mask${selected.has(i) ? ' io-selected' : ''}`, i, pickShape(i)))}
                  {draft ? shapeEl(draft, 'io-mask io-draft', 'draft') : null}
                  {draft?.shape === 'polygon' ? (draft.points ?? []).map(([x, y], i) => <circle key={i} className="io-point" cx={x} cy={y} r={0.006} />) : null}
                </svg>
              </div>
            </div>
            <div className="dialog-row io-foot">
              <label className="dialog-field">
                Label {sel.length ? `(${sel.length} selected)` : ''}
                <input
                  type="text"
                  disabled={!sel.length}
                  placeholder={sel.length ? 'Shown on the answer' : 'Select a mask to label it'}
                  value={sel.length && sel.every((s) => s.label === sel[0].label) ? (sel[0].label ?? '') : ''}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              <p className="io-help">
                Drag to draw. Click points for a polygon, then click the first point or press Enter. Masks in one group become one card.
              </p>
            </div>
          </>
        ) : (
          <p className="io-help">Choose a picture from the hive, or add one from your computer.</p>
        )}
        <div className="dialog-actions">
          <span className="io-count">{cards ? `${cards} card${cards === 1 ? '' : 's'}` : ''}</span>
          <Button variant="quiet" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!imagePath || !shapes.length || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : open.line !== undefined ? 'Save' : `Add ${cards || ''} card${cards === 1 ? '' : 's'}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
