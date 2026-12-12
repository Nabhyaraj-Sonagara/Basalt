// The host side of Obsidian plugins. An Obsidian plugin runs in the same sandboxed frame as any
// Basalt plugin, with Basalt's Obsidian API layer (main/obsidian/shim.js) loaded before it. This
// file answers that layer's requests, sends it what changes in Basalt (the open note, the editor,
// the files, the theme), and places its frame when it shows a settings tab, a view or a dialog.
import type { TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import type { HiveChange, PluginManifest, PluginPermission } from '../../shared/api';
import { api, openLink, openPath } from './actions';
import { activeTab, getState, setState, subscribe } from './store';
import { editorFor, editorListeners } from '../components/Editor';

/** What a running Obsidian plugin reported, for Settings and the right panel. */
export interface ObsidianRuntime {
  ready?: boolean;
  error?: string;
  /** Parts of Obsidian's API the plugin used that Basalt doesn't have. */
  missing: string[];
  settingsTab?: boolean;
  /** A view the plugin opened in the sidebar. */
  view?: { title: string; icon?: string } | null;
  modal?: boolean;
}

type Handler = (id: string, params: Record<string, unknown>) => unknown;

export interface ObsidianHostContext {
  frameOf(id: string): HTMLIFrameElement | undefined;
  manifestOf(id: string): PluginManifest | undefined;
  /** Ids of running plugins. */
  ids(): string[];
  need(id: string, perm: PluginPermission): void;
  text(v: unknown, name: string, max?: number): string;
  notePath(v: unknown): string;
}

let ctx: ObsidianHostContext | null = null;

const isObsidian = (id: string) => !!ctx?.manifestOf(id)?.obsidian;
const post = (id: string, event: string, data: unknown) => ctx?.frameOf(id)?.contentWindow?.postMessage({ basalt: 1, event, data }, '*');
const canRead = (id: string) => !!getState().pluginsEnabled[id]?.includes('read');
const obsidianIds = () => (ctx?.ids() ?? []).filter(isObsidian);

/** Same hash as the API layer's hashText (djb2), to see whether the editor moved on. */
export function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16);
}

const hidden = (p: string) => p.split('/').some((s) => s.startsWith('.'));

function runtime(id: string, patch: Partial<ObsidianRuntime>): void {
  setState((s) => ({ obsidian: { ...s.obsidian, [id]: { ...(s.obsidian[id] ?? { missing: [] }), ...patch } } }));
}

/** The note in the active tab and its editor, if one is open. */
function activeEditor(): { path: string; view?: EditorView } | null {
  const tab = activeTab();
  if (tab?.kind !== 'note' || !tab.path) return null;
  return { path: tab.path, view: editorFor(tab.id) };
}

const selectionOf = (view: EditorView) => view.state.selection.ranges.map((r) => ({ anchor: r.anchor, head: r.head }));

async function activeNote(): Promise<{ path: string; text: string; selection: { anchor: number; head: number }[] } | null> {
  const a = activeEditor();
  if (!a) return null;
  if (a.view) return { path: a.path, text: a.view.state.doc.toString(), selection: selectionOf(a.view) };
  return { path: a.path, text: await api().hive.read(a.path), selection: [] };
}

// ---------- theme ----------

const TOKENS = [
  'surface', 'surface-raised', 'surface-sunken', 'surface-hover', 'line', 'line-strong', 'ink', 'ink-muted', 'ink-faint',
  'honey', 'on-honey', 'honey-text', 'honey-soft', 'ember', 'moss', 'sky', 'link', 'scrim', 'font-sans', 'font-mono',
  'radius-xs', 'radius-sm', 'radius-md', 'shadow-sm', 'shadow-lg',
];

function isDark(): boolean {
  const t = document.documentElement.dataset.theme;
  return t === 'basalt' || (t === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function themeInfo(): { theme: 'light' | 'dark'; vars: Record<string, string> } {
  const dark = isDark();
  const css = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const k of TOKENS) {
    const v = css.getPropertyValue(`--${k}`).trim();
    if (v) vars[`--${k}`] = v;
  }
  return { theme: dark ? 'dark' : 'light', vars };
}

function platform(): string {
  const p = navigator.userAgent;
  return /Mac/i.test(p) ? 'mac' : /Win/i.test(p) ? 'windows' : 'linux';
}

// ---------- requests ----------

const PROTECTED = new Set(['manifest.json', 'main.js', 'styles.css', '.basalt-source.json', '__basalt_obsidian_main.js']);
function ownFile(c: ObsidianHostContext, v: unknown): string {
  const name = c.text(v, 'name', 200);
  if (!/^[A-Za-z0-9_][A-Za-z0-9._ -]*(\/[A-Za-z0-9_][A-Za-z0-9._ -]*)*$/.test(name) || name.split('/').includes('..')) throw new Error(`Basalt plugins can't use the file "${name}".`);
  return name;
}

/** Waits for Basalt to send the edit to the editor, then checks the text didn't move on. */
async function applyEdit(c: ObsidianHostContext, p: Record<string, unknown>): Promise<boolean> {
  const path = c.notePath(p.path);
  const change = p.change as { from?: unknown; to?: unknown; insert?: unknown } | null;
  const a = activeEditor();
  const view = a?.path === path ? a.view : undefined;
  if (view) {
    const cur = view.state.doc.toString();
    if (hashText(cur) !== p.baseHash) throw new Error('The note changed while the plugin worked on it. Try again.');
    const len = cur.length;
    const clamp = (n: unknown) => Math.max(0, Math.min(len, Number(n) | 0));
    const spec: TransactionSpec = {};
    let after = len;
    if (change) {
      const from = clamp(change.from);
      const to = Math.max(from, clamp(change.to));
      const insert = c.text(change.insert, 'insert');
      spec.changes = { from, to, insert };
      after = len - (to - from) + insert.length;
    }
    const ranges = Array.isArray(p.selection) ? (p.selection as { anchor?: unknown; head?: unknown }[]) : [];
    if (ranges.length) {
      const fit = (n: unknown) => Math.max(0, Math.min(after, Number(n) | 0));
      spec.selection = { anchor: fit(ranges[0].anchor), head: fit(ranges[0].head ?? ranges[0].anchor) };
    }
    if (spec.changes || spec.selection) view.dispatch({ ...spec, scrollIntoView: true });
    return true;
  }
  if (!change) return true;
  // Not open in an editor: change the file.
  const cur = await api().hive.read(path);
  if (hashText(cur) !== p.baseHash) throw new Error('The note changed while the plugin worked on it. Try again.');
  const from = Math.max(0, Math.min(cur.length, Number(change.from) | 0));
  const to = Math.max(from, Math.min(cur.length, Number(change.to) | 0));
  await api().hive.write(path, cur.slice(0, from) + c.text(change.insert, 'insert') + cur.slice(to));
  return true;
}

function confirmUrl(url: string): void {
  if (!/^(https?:|mailto:)/i.test(url)) throw new Error('Basalt only opens web and mail links.');
  setState({
    prompt: {
      title: 'Open this link?',
      message: `A plugin wants to open:\n${url}`,
      label: '',
      value: '',
      confirm: 'Open',
      onSubmit: () => void api().app.openExternal(url),
    },
  });
}

export function obsidianHandlers(c: ObsidianHostContext): Record<string, Handler> {
  ctx = c;
  const only = (id: string) => {
    if (!isObsidian(id)) throw new Error('Only Obsidian plugins can use this.');
  };
  return {
    'obsidian.init': async (id) => {
      only(id);
      c.need(id, 'read');
      const hive = getState().hive;
      if (!hive) throw new Error('No hive is open');
      runtime(id, { ready: false, error: undefined });
      return {
        manifest: c.manifestOf(id),
        files: hive.files.filter((f) => !hidden(f.path)),
        hiveName: hive.info.name,
        platform: platform(),
        settings: hive.info.settings,
        active: await activeNote(),
        ...themeInfo(),
      };
    },
    'obsidian.readMany': async (id, p) => {
      only(id);
      c.need(id, 'read');
      const paths = Array.isArray(p.paths) ? p.paths.slice(0, 200) : [];
      const out: Record<string, string> = {};
      await Promise.all(
        paths.map(async (x) => {
          try {
            const path = c.notePath(x);
            out[path] = await api().hive.read(path);
          } catch {
            /* skip what can't be read */
          }
        }),
      );
      return out;
    },
    'obsidian.create': async (id, p) => {
      only(id);
      c.need(id, 'write');
      const path = c.notePath(p.path);
      if (getState().hive?.files.some((f) => f.path === path)) throw new Error(`File already exists: ${path}`);
      const text = p.text == null ? '' : c.text(p.text, 'text');
      const made = await api().hive.create(path, text);
      return { path: made, kind: 'file', ext: made.slice(made.lastIndexOf('.') + 1).toLowerCase(), mtime: Date.now(), size: text.length };
    },
    'obsidian.write': async (id, p) => {
      only(id);
      c.need(id, 'write');
      await api().hive.write(c.notePath(p.path), c.text(p.text, 'text'));
      return true;
    },
    'obsidian.mkdir': async (id, p) => {
      only(id);
      c.need(id, 'write');
      const path = c.text(p.path, 'path', 1000).replace(/^\/+|\/+$/g, '');
      if (!path || path.split('/').some((s) => !s || s === '..' || s.startsWith('.'))) throw new Error('That path is outside the hive’s notes');
      return api().hive.createFolder(path);
    },
    'obsidian.rename': async (id, p) => {
      only(id);
      c.need(id, 'write');
      const from = c.text(p.from, 'from', 1000);
      const to = c.text(p.to, 'to', 1000);
      if ([from, to].some((x) => !x || x.split('/').some((s) => !s || s === '..' || s.startsWith('.')))) throw new Error('That path is outside the hive’s notes');
      return (await api().hive.rename(from, to)).path;
    },
    'obsidian.trash': async (id, p) => {
      only(id);
      c.need(id, 'write');
      const path = c.text(p.path, 'path', 1000);
      if (path.split('/').some((s) => !s || s === '..' || s.startsWith('.'))) throw new Error('That path is outside the hive’s notes');
      await api().hive.trash(path);
      return true;
    },
    'obsidian.data.load': (id) => {
      only(id);
      return api().hive.readConfigText(`plugins/${id}/data.json`);
    },
    'obsidian.data.save': async (id, p) => {
      only(id);
      await api().hive.writeConfigText(`plugins/${id}/data.json`, c.text(p.text, 'text', 20_000_000));
      return true;
    },
    'obsidian.pluginFile': async (id, p) => {
      only(id);
      const op = p.op;
      if (op === 'list') return (await api().hive.readConfigText(`plugins/${id}/data.json`)) == null ? [] : ['data.json'];
      const name = ownFile(c, p.name);
      const where = `plugins/${id}/${name}`;
      if (op === 'exists') return (await api().hive.readConfigText(where)) != null;
      if (op === 'read') {
        const t = await api().hive.readConfigText(where);
        if (t == null) throw new Error(`No such file: ${name}`);
        return t;
      }
      if (op === 'write') {
        if (PROTECTED.has(name)) throw new Error(`Plugins can't change their own ${name}.`);
        await api().hive.writeConfigText(where, c.text(p.text, 'text', 20_000_000));
        return true;
      }
      throw new Error("Basalt can't delete files in a plugin's folder.");
    },
    'obsidian.editor.apply': (id, p) => {
      only(id);
      c.need(id, 'write');
      return applyEdit(c, p);
    },
    'obsidian.editor.exec': (id, p) => {
      only(id);
      c.need(id, 'write');
      const view = activeEditor()?.view;
      if (!view) return false;
      return p.command === 'undo' ? undo(view) : p.command === 'redo' ? redo(view) : false;
    },
    'obsidian.open': async (id, p) => {
      only(id);
      c.need(id, 'read');
      const newTab = !!p.newLeaf;
      const line = typeof p.line === 'number' ? p.line : undefined;
      if (p.link != null) {
        const sub = p.subpath == null ? undefined : c.text(p.subpath, 'subpath', 500);
        await openLink(c.text(p.link, 'link', 1000), sub, p.sourcePath == null ? '' : c.text(p.sourcePath, 'sourcePath', 1000), { newTab, line });
        return true;
      }
      const path = c.notePath(p.path);
      if (!getState().hive?.files.some((f) => f.path === path)) throw new Error(`No file at ${path}`);
      openPath(path, { newTab, line });
      return true;
    },
    'obsidian.openUrl': (id, p) => {
      only(id);
      confirmUrl(c.text(p.url, 'url', 2000));
      return true;
    },
    'obsidian.reveal': (id) => {
      only(id);
      setState({ rightOpen: true, rightView: 'plugins' });
      return true;
    },
    'obsidian.display': (id, p) => {
      only(id);
      const v = p.view as { title?: unknown; icon?: unknown } | null;
      runtime(id, {
        modal: !!p.modal,
        view: v ? { title: c.text(v.title ?? '', 'title', 120) || c.manifestOf(id)!.name, icon: typeof v.icon === 'string' ? v.icon.slice(0, 60) : undefined } : null,
      });
      if (v) setState((s) => (s.rightView === 'plugins' && s.rightOpen ? {} : { rightOpen: true, rightView: 'plugins' }));
      place();
      return true;
    },
    'obsidian.settingsTab': (id, p) => {
      only(id);
      runtime(id, { settingsTab: p.has !== false });
      return true;
    },
    'obsidian.openSettings': (id) => {
      only(id);
      setState({ settingsOpen: 'plugins' });
      return true;
    },
    'obsidian.runCommand': (id) => {
      only(id);
      throw new Error("Basalt can't run Obsidian's own commands or other plugins' commands.");
    },
    'obsidian.report': (id, p) => {
      only(id);
      const missing = Array.isArray(p.missing) ? p.missing.filter((x): x is string => typeof x === 'string').slice(0, 50).map((x) => x.slice(0, 120)) : [];
      const patch: Partial<ObsidianRuntime> = { missing };
      if (p.ready) patch.ready = true;
      if (p.error != null) patch.error = c.text(String(p.error), 'error', 500);
      runtime(id, patch);
      return true;
    },
  };
}

/** The editor's copy of the note, for an Obsidian command that edits it. */
export function editorSnapshot(): { path: string; text: string; selection: { anchor: number; head: number }[] } | null {
  const a = activeEditor();
  if (!a?.view) return null;
  return { path: a.path, text: a.view.state.doc.toString(), selection: selectionOf(a.view) };
}

/** Forgets what a stopped plugin reported. */
export function forgetObsidian(id: string): void {
  if (!getState().obsidian[id]) return;
  setState((s) => {
    const { [id]: _gone, ...rest } = s.obsidian;
    return { obsidian: rest };
  });
  place();
}

// ---------- events to running plugins ----------

let lastPath: string | null | undefined;
let lastTheme = '';
let lastSettings: unknown;
subscribe(() => {
  const s = getState();
  const tab = activeTab(s);
  const path = tab?.kind === 'note' ? tab.path : null;
  if (path !== lastPath) {
    lastPath = path;
    const ids = obsidianIds().filter(canRead);
    if (ids.length) void activeNote().then((note) => ids.forEach((id) => post(id, 'obsidian:file-open', note ?? { path: tab?.path ?? null })));
  }
  if (s.theme !== lastTheme) {
    lastTheme = s.theme;
    sendTheme();
  }
  const settings = s.hive?.info.settings;
  if (settings && settings !== lastSettings) {
    lastSettings = settings;
    for (const id of obsidianIds()) post(id, 'obsidian:settings', settings);
  }
  place();
});

function sendTheme(): void {
  // After the theme's CSS applies.
  requestAnimationFrame(() => {
    const t = themeInfo();
    for (const id of obsidianIds()) post(id, 'obsidian:theme', t);
  });
}
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', sendTheme);

let editorTimer: number | null = null;
editorListeners.add((tabId) => {
  if (activeTab()?.id !== tabId) return;
  if (editorTimer != null) clearTimeout(editorTimer);
  editorTimer = window.setTimeout(() => {
    editorTimer = null;
    const snap = editorSnapshot();
    if (!snap) return;
    for (const id of obsidianIds().filter(canRead)) post(id, 'obsidian:editor', snap);
  }, 120);
});

/** Tells running Obsidian plugins what changed in the hive's files. Call from hive.onChange. */
export function obsidianHiveChanged(changes: HiveChange[]): void {
  const ids = obsidianIds().filter(canRead);
  if (!ids.length) return;
  const visible = changes.filter((ch) => !hidden(ch.path));
  if (!visible.length) return;
  // Wait for the snapshot, which knows whether a new path is a file or a folder.
  window.setTimeout(() => {
    const files = new Map((getState().hive?.files ?? []).map((f) => [f.path, f]));
    const out = visible.map((ch) => {
      if (ch.type === 'rename' || ch.type === 'delete') return ch;
      const f = files.get(ch.path);
      return f ? { ...ch, kind: f.kind, ext: f.ext, mtime: f.mtime, size: f.size } : { ...ch, kind: /\.[^/]+$/.test(ch.path) ? 'file' : 'folder' };
    });
    for (const id of ids) post(id, 'obsidian:vault', { changes: out });
  }, 200);
}

// ---------- placing the frame ----------

type Surface = 'settings' | 'view';
const slots = new Map<string, Map<Surface, HTMLElement>>();
const shownMode = new Map<string, string>();
let raf = 0;

/** Marks where a plugin's settings or view should show. Returns a function that removes it. */
export function registerObsidianSlot(id: string, surface: Surface, el: HTMLElement): () => void {
  let m = slots.get(id);
  if (!m) slots.set(id, (m = new Map()));
  m.set(surface, el);
  place();
  return () => {
    if (slots.get(id)?.get(surface) === el) slots.get(id)!.delete(surface);
    place();
  };
}

function setMode(id: string, mode: string): void {
  if (shownMode.get(id) === mode) return;
  shownMode.set(id, mode);
  post(id, 'obsidian:surface', { mode });
}

function hide(frame: HTMLIFrameElement): void {
  // A hidden frame must not keep the keyboard, or Basalt's own shortcuts stop working.
  if (document.activeElement === frame) frame.blur();
  frame.classList.remove('obsidian-shown');
  frame.style.cssText = '';
}

function show(frame: HTMLIFrameElement, r: { left: number; top: number; width: number; height: number }, layer: string): void {
  frame.classList.add('obsidian-shown');
  frame.dataset.layer = layer;
  // The frame's colour scheme must match its page's, or Chromium paints it opaque.
  const want = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;color-scheme:${isDark() ? 'dark' : 'light'};`;
  if (frame.style.cssText.replace(/\s/g, '') !== want) frame.style.cssText = want;
}

/** Puts each Obsidian plugin's frame where it shows now: a dialog, a slot or nowhere. */
export function place(): void {
  if (!ctx) return;
  const s = getState();
  let moving = false;
  for (const id of obsidianIds()) {
    const frame = ctx.frameOf(id);
    if (!frame) continue;
    const rt = s.obsidian[id];
    const mine = slots.get(id);
    const settingsSlot = mine?.get('settings');
    const viewSlot = rt?.view ? mine?.get('view') : undefined;
    // Basalt's own dialogs go over plugin views.
    const covered = !!(s.prompt || s.palette);
    if (rt?.modal) {
      show(frame, { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }, 'modal');
      setMode(id, 'modal');
    } else if (settingsSlot?.isConnected && s.settingsOpen === 'plugins' && !s.prompt) {
      show(frame, settingsSlot.getBoundingClientRect(), 'settings');
      setMode(id, 'settings');
      moving = true;
    } else if (viewSlot?.isConnected && !covered && !s.settingsOpen) {
      show(frame, viewSlot.getBoundingClientRect(), 'view');
      setMode(id, 'view');
      moving = true;
    } else {
      hide(frame);
      setMode(id, 'hidden');
    }
  }
  // Follow slots as the layout moves (scrolling, resizing panels).
  if (moving && !raf) raf = requestAnimationFrame(() => ((raf = 0), place()));
}
window.addEventListener('resize', () => place());

/** Called by the plugin host when a frame starts: its mode starts hidden. */
export function obsidianFrameStarted(id: string): void {
  shownMode.delete(id);
}
