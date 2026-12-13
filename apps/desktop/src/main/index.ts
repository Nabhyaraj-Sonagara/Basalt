import { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, screen, session, shell } from 'electron';
import { existsSync, promises as fs } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { CONFIG_DIR, Hive, ReviewStore, backupReviewData, checkMedia, deckOf, duplicatesOf, emptyCards, exportApkg, exportCsv, findDuplicates, findReplace, importAnkiFile, parseBasaltUri, safeRelPath, type CustomStudy, type FlagNumber, type HiveEvent, type ReviewRating, type StatsRange, type StudySession } from '@basalt/core';
import {
  PROVIDER_PRESETS,
  SemanticIndex,
  buildSystemPrompt,
  CLAUDE_CONSOLE_DOCS,
  CLAUDE_CONSOLE_LOGIN,
  claudeConsoleSignIn,
  createEmbedder,
  createProvider,
  extractFlashcards,
  extractIllustration,
  flashcardsPrompt,
  illustrationPrompt,
  openAiBaseUrl,
  type ProviderConfig,
  type SemanticHit,
} from '@basalt/ai';
import type { AiSettings, AppInfo, CardsExportRequest, CardsExportResult, CardsImportOptions, ChatStart, FlashcardsRequest, IllustrateRequest, ConnectClientId, HiveChange, HiveSnapshot, NoteSummary, ProviderSettings, UriRequest } from '../shared/api';
import { editableContextMenu, installMenu } from './menu';
import { checkForUpdates, initUpdater, installUpdate, updateStatus } from './updater';
import { SyncController } from './sync';
import { startMcpMode } from './mcp-mode';
import { connectClient, connectStatus, disconnectClient, findExecutable, mcpLaunchCommand } from './connect';
import { NO_KEYCHAIN_HINT, keychainAvailable, sameEndpoint, writePrivateFile } from './secrets';
import { detectLocalModels, signInWithOpenRouter } from './openrouter';
import { PAGE_CSP, PAGE_SCHEME, pageResponse } from './pages';
import { PLUGIN_CSP, PLUGIN_SCHEME, listPlugins, parseManifest, pluginResponse } from './plugins';
import { logLine, withTimeout } from './log';
import { REGISTRY_URL, installEntry, loadRegistry, type Fetcher, type RegistryEntry } from './marketplace';
import { installObsidianPlugin, loadCommunityList, searchCommunityList, type ObsidianCatalogEntry, type ObsidianFetcher } from './obsidian';

const isDev = !!process.env.ELECTRON_RENDERER_URL;
const here = import.meta.dirname;

const MCP_MODE = process.argv.includes('--mcp');

if (!MCP_MODE) protocol.registerSchemesAsPrivileged([
  { scheme: 'basalt-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  // HTML pages from the hive; see pages.ts for how they're fenced in.
  { scheme: PAGE_SCHEME, privileges: { standard: true, secure: true, stream: true } },
  // Plugins from .basalt/plugins; see plugins.ts.
  { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, stream: true } },
]);

// ---------- persisted app state ----------

interface AppState {
  recent: { path: string; name: string; opened: number }[];
  lastHive: string | null;
}

const statePath = () => join(app.getPath('userData'), 'state.json');
let appState: AppState = { recent: [], lastHive: null };

async function loadState() {
  try {
    appState = { ...appState, ...JSON.parse(await fs.readFile(statePath(), 'utf8')) };
  } catch {
    /* first run */
  }
}
async function saveState() {
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(statePath(), JSON.stringify(appState, null, 2));
}

// ---------- hive ----------

let hive: Hive | null = null;
/** The main window. */
let win: BrowserWindow | null = null;
/** Pop-out windows, each showing one note. */
const popouts = new Set<BrowserWindow>();

function broadcast(channel: string, payload: unknown) {
  for (const w of [win, ...popouts]) if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
}

function closePopouts() {
  for (const w of popouts) w.close();
  popouts.clear();
}
let semantic: SemanticIndex | null = null;
const sync = new SyncController(
  (s) => broadcast('sync:status', s),
  (paths) => {
    // Another device's flashcard reviews arrived.
    if (paths.some((p) => p.startsWith(`${CONFIG_DIR}/review/`))) void review?.reloadLogs();
  },
);

// ---------- flashcards ----------

let review: ReviewStore | null = null;
let deviceId: string | null = null;

/** A random id for this device, so its review log has its own files (which never conflict in sync). */
async function getDeviceId(): Promise<string> {
  if (deviceId) return deviceId;
  const file = join(app.getPath('userData'), 'device.json');
  try {
    deviceId = String(JSON.parse(await fs.readFile(file, 'utf8')).id || '') || null;
  } catch {
    /* first run */
  }
  if (!deviceId) {
    deviceId = randomUUID().replace(/-/g, '').slice(0, 16);
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ id: deviceId }));
  }
  return deviceId;
}

/** Card ids from the renderer: one id or a list. */
function cardIds(v: unknown): string[] {
  const list = Array.isArray(v) ? v : [v];
  return list.map(String).filter(Boolean).slice(0, 10000);
}

function requireReview(): ReviewStore {
  if (!review) throw new Error('No hive is open.');
  return review;
}

async function openReview(h: Hive) {
  review?.close();
  review = new ReviewStore(h, await getDeviceId());
  let timer: NodeJS.Timeout | null = null;
  review.on('change', () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      broadcast('review:change', null);
    }, 120);
  });
  await review.load();
  // Once a month, a local zip of the review history, in case a sync or an edit goes wrong.
  const store = review;
  setTimeout(() => void backupReviewData(store).catch((e) => console.warn('Review backup failed:', e)), 15000).unref();
}
let semanticDirty = true;
let pending: HiveChange[] = [];
let flushTimer: NodeJS.Timeout | null = null;

function requireHive(): Hive {
  if (!hive) throw new Error('No hive is open.');
  return hive;
}

function summaries(h: Hive): NoteSummary[] {
  return [...h.notes.values()].map((n) => ({
    path: n.path,
    title: n.title,
    aliases: n.aliases,
    tags: n.tags,
    headings: n.headings.map((x) => ({ level: x.level, text: x.text, line: x.line })),
    blocks: n.blocks.map((b) => b.id),
    mtime: n.mtime,
    wordCount: n.wordCount,
    view: typeof n.frontmatter.view === 'string' ? n.frontmatter.view : undefined,
  }));
}

function snapshot(h: Hive): HiveSnapshot {
  return { info: { root: h.root, name: h.name, settings: h.settings }, tree: h.tree(), files: h.list(), notes: summaries(h) };
}

async function openHive(path: string, create = false): Promise<HiveSnapshot> {
  const root = resolve(path);
  if (hive?.root === root) return snapshot(hive);
  closePopouts();
  await hive?.close();
  hive = await Hive.open(root, { watch: true, create });
  semantic = null;
  semanticDirty = true;
  await hive.agentsGuide();
  hive.on('change', (e: HiveEvent) => {
    semanticDirty = true;
    pending.push(e);
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        const batch = pending;
        pending = [];
        broadcast('hive:change', batch);
      }, 80);
    }
  });
  appState.recent = [{ path: root, name: hive.name, opened: Date.now() }, ...appState.recent.filter((r) => r.path !== root)].slice(0, 12);
  appState.lastHive = root;
  await saveState();
  win?.setTitle(`${hive.name} — Basalt`);
  await openReview(hive);
  void sync.attach(hive);
  return snapshot(hive);
}

// ---------- AI settings and keys ----------

interface AiStore {
  providers: Omit<ProviderConfig, 'apiKey'>[];
  keys: Record<string, string>;
  chatProvider: string | null;
  embeddings: string;
}

const aiPath = () => join(app.getPath('userData'), 'ai.json');
let ai: AiStore = { providers: [], keys: {}, chatProvider: null, embeddings: 'builtin' };
/** Keys held only in memory when the OS keychain isn't available. */
const memoryKeys = new Map<string, string>();
/** True only when the OS keychain really protects keys (see secrets.ts for Linux without a keyring). */
const keychain = () => keychainAvailable(safeStorage);

async function loadAi() {
  try {
    ai = { ...ai, ...JSON.parse(await fs.readFile(aiPath(), 'utf8')) };
  } catch {
    /* defaults */
  }
  // Keys saved with Linux's fallback "encryption" (a fixed password) come off the disk: they still
  // work for this session, and the Settings warning explains how to keep them across restarts.
  if (!keychain() && Object.keys(ai.keys).length) {
    for (const [id, enc] of Object.entries(ai.keys)) {
      try {
        if (safeStorage.isEncryptionAvailable()) memoryKeys.set(id, safeStorage.decryptString(Buffer.from(enc, 'base64')));
      } catch {
        /* unreadable; it has to be entered again */
      }
    }
    ai.keys = {};
    await saveAi();
  }
}
async function saveAi() {
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await writePrivateFile(aiPath(), JSON.stringify(ai, null, 2));
}

function keyFor(id: string): string | undefined {
  if (memoryKeys.has(id)) return memoryKeys.get(id);
  const enc = ai.keys[id];
  if (!enc || !keychain()) return undefined;
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch {
    return undefined;
  }
}

function providerConfig(id: string): ProviderConfig {
  const p = ai.providers.find((x) => x.id === id);
  if (!p) throw new Error('That model provider is no longer set up. Pick another in Settings → Assistant.');
  return { ...p, apiKey: keyFor(id) };
}

async function aiSettings(): Promise<AiSettings> {
  // Only checks that a Claude Console sign-in exists (made with `ant auth login`).
  // Basalt never reads the token: the Anthropic SDK picks it up when no key is set.
  const consoleSignIn = await claudeConsoleSignIn();
  return {
    providers: ai.providers.map((p) => {
      const hasKey = !!keyFor(p.id);
      return { ...p, hasKey, signedIn: p.kind === 'anthropic' && !hasKey && consoleSignIn.signedIn };
    }),
    chatProvider: ai.chatProvider,
    embeddings: ai.embeddings,
    keychain: keychain(),
    keychainNote: keychain() ? null : NO_KEYCHAIN_HINT,
    claudeConsole: { ...consoleSignIn, cli: !!findExecutable('ant'), loginCommand: CLAUDE_CONSOLE_LOGIN, docsUrl: CLAUDE_CONSOLE_DOCS },
  };
}

async function semanticIndex(): Promise<SemanticIndex> {
  const h = requireHive();
  if (!semantic) {
    const cfg = ai.embeddings !== 'builtin' && ai.providers.some((p) => p.id === ai.embeddings) ? providerConfig(ai.embeddings) : null;
    semantic = new SemanticIndex(h, createEmbedder(cfg));
    semanticDirty = true;
  }
  if (semanticDirty) {
    semanticDirty = false;
    await semantic.update((done, total) => broadcast('ai:index-progress', { done, total }));
  }
  return semantic;
}

const chats = new Map<string, AbortController>();

async function runChat(req: ChatStart, to: Electron.WebContents) {
  const ctrl = new AbortController();
  chats.set(req.id, ctrl);
  const send = (e: object) => {
    if (!to.isDestroyed()) to.send('ai:chat', { id: req.id, ...e });
  };
  try {
    const h = requireHive();
    const cfg = providerConfig(req.providerId);
    if (!cfg.model) throw new Error(`Pick a model for ${cfg.label} in Settings → Assistant.`);
    const lastUser = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    let retrieved: (SemanticHit & { text?: string })[] = [];
    if (req.context.useHive && lastUser) {
      const hits = (await (await semanticIndex()).topChunks(lastUser, 6)).filter((x) => x.path !== req.context.notePath);
      retrieved = await Promise.all(
        hits.map(async (hit) => {
          const section = hit.heading ? await h.readSubpath(hit.path, '#' + hit.heading).catch(() => '') : '';
          return { ...hit, text: (section || (await h.readSubpath(hit.path))).slice(0, 2500) };
        }),
      );
    }
    const currentNote = req.context.notePath && h.exists(req.context.notePath) ? { path: req.context.notePath, text: (await h.read(req.context.notePath)).slice(0, 60000) } : undefined;
    const system = buildSystemPrompt({ hiveName: h.name, agentsGuide: await h.agentsGuide(), currentNote, selection: req.context.selection, retrieved });
    for await (const text of createProvider(cfg).stream({ system, messages: req.messages, signal: ctrl.signal })) send({ type: 'delta', text });
    send({ type: 'done', sources: [...new Set(retrieved.map((r) => r.path))] });
  } catch (err) {
    if (ctrl.signal.aborted) send({ type: 'done', sources: [] });
    else send({ type: 'error', message: (err as Error).message });
  } finally {
    chats.delete(req.id);
  }
}

const illustrations = new Map<string, AbortController>();

/** One answer from the chat model: a mind-map outline or Mermaid source for a note or a picture. */
async function illustrate(req: IllustrateRequest): Promise<{ text: string }> {
  const h = requireHive();
  const id = req.providerId ?? ai.chatProvider;
  if (!id) throw new Error('Set up a model in Settings → Assistant first.');
  const cfg = providerConfig(id);
  if (!cfg.model) throw new Error(`Pick a model for ${cfg.label} in Settings → Assistant.`);
  const note = req.notePath && h.exists(req.notePath) ? await h.read(req.notePath) : undefined;
  const title = req.notePath ? h.notes.get(req.notePath)?.title : undefined;
  const { system, user } = illustrationPrompt({ kind: req.kind, title, text: note, hasImage: !!req.image, instructions: req.instructions });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180_000);
  if (req.id) illustrations.set(req.id, ctrl);
  try {
    let out = '';
    const messages = [{ role: 'user' as const, content: user, ...(req.image ? { images: [req.image] } : {}) }];
    for await (const t of createProvider(cfg).stream({ system, messages, maxTokens: 8000, signal: ctrl.signal })) out += t;
    return { text: extractIllustration(req.kind, out) };
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error(req.id && !illustrations.has(req.id) ? 'Cancelled.' : 'The model took too long to answer.');
    const msg = (err as Error).message;
    if (req.image && /image|vision|multimodal|modalit/i.test(msg)) throw new Error(`${cfg.label} (${cfg.model}) can't read pictures. Pick a model that can see images in Settings → Assistant. ${msg}`);
    throw err;
  } finally {
    clearTimeout(timer);
    if (req.id) illustrations.delete(req.id);
  }
}

/** Asks the chat model for flashcards from a note (or a selection of it); nothing is written yet. */
async function generateFlashcards(req: FlashcardsRequest): Promise<{ cards: { line: string; kind: string; front: string; back: string }[] }> {
  const h = requireHive();
  const id = req.providerId ?? ai.chatProvider;
  if (!id) throw new Error('Set up a model in Settings → Assistant first.');
  const cfg = providerConfig(id);
  if (!cfg.model) throw new Error(`Pick a model for ${cfg.label} in Settings → Assistant.`);
  const text = req.selection?.trim() || (h.exists(req.notePath) ? await h.read(req.notePath) : '');
  if (!text.trim()) throw new Error('The note is empty.');
  const title = h.notes.get(req.notePath)?.title;
  const { system, user } = flashcardsPrompt({ title, text, count: req.count, style: req.style, instructions: req.instructions });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180_000);
  if (req.id) illustrations.set(req.id, ctrl);
  try {
    let out = '';
    for await (const t of createProvider(cfg).stream({ system, messages: [{ role: 'user', content: user }], maxTokens: 8000, signal: ctrl.signal })) out += t;
    return { cards: extractFlashcards(out, Math.max(1, Math.min(50, req.count))) };
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error(req.id && !illustrations.has(req.id) ? 'Cancelled.' : 'The model took too long to answer.');
    throw err;
  } finally {
    clearTimeout(timer);
    if (req.id) illustrations.delete(req.id);
  }
}

async function saveProvider(p: ProviderSettings, apiKey?: string | null): Promise<AiSettings> {
  const { hasKey: _ignored, signedIn: _signedIn, ...cfg } = p;
  // `http://localhost:1234` means `http://localhost:1234/v1` (LM Studio and friends only answer under /v1).
  if (cfg.kind === 'openai-compatible' && cfg.baseUrl) cfg.baseUrl = openAiBaseUrl(cfg.baseUrl);
  const i = ai.providers.findIndex((x) => x.id === cfg.id);
  // A saved key is only ever sent to the server it was entered for.
  const moved = i >= 0 && !sameEndpoint(ai.providers[i].baseUrl, cfg.baseUrl);
  if (i >= 0) ai.providers[i] = cfg;
  else ai.providers.push(cfg);
  if (apiKey === null || (moved && !apiKey)) {
    delete ai.keys[cfg.id];
    memoryKeys.delete(cfg.id);
  } else if (apiKey) {
    if (keychain()) {
      ai.keys[cfg.id] = safeStorage.encryptString(apiKey).toString('base64');
      memoryKeys.delete(cfg.id);
    } else memoryKeys.set(cfg.id, apiKey);
  }
  if (!ai.chatProvider) ai.chatProvider = cfg.id;
  if (ai.embeddings === cfg.id) semantic = null;
  await saveAi();
  return aiSettings();
}

// ---------- IPC ----------

/** Only Basalt's own renderer may call into the main process. */
function trustedSender(e: Electron.IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w || (w !== win && !popouts.has(w))) return false;
  if (e.senderFrame !== e.sender.mainFrame) return false;
  if (isDev) return url.startsWith(process.env.ELECTRON_RENDERER_URL!);
  return url.startsWith(pathToFileURL(join(here, '../renderer/')).toString());
}

const pluginsDir = () => join(requireHive().root, CONFIG_DIR, 'plugins');

let catalog: { at: number; list: RegistryEntry[] } | null = null;
const registrySource = () => process.env.BASALT_PLUGIN_REGISTRY || REGISTRY_URL;
const fetchRaw: Fetcher = (url) => net.fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
const fetchGithub: ObsidianFetcher = (url, init) => net.fetch(url, { cache: 'no-store', headers: init?.headers, signal: AbortSignal.timeout(30_000) });
// Obsidian's community plugin list (see obsidian/). BASALT_OBSIDIAN_LIST may point at a local copy, for tests.
let obsidianList: { at: number; list: ObsidianCatalogEntry[] } | null = null;
async function communityList(refresh?: boolean): Promise<ObsidianCatalogEntry[]> {
  if (!refresh && obsidianList && Date.now() - obsidianList.at < 60 * 60_000) return obsidianList.list;
  const list = await loadCommunityList(fetchGithub, process.env.BASALT_OBSIDIAN_LIST || undefined);
  obsidianList = { at: Date.now(), list };
  return list;
}

function handle(channel: string, fn: (this: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!trustedSender(e)) throw new Error(`Blocked ${channel} from an untrusted frame`);
    return fn.apply(e, args);
  });
}

// ---------- basalt:// links ----------

let pendingUri: UriRequest | null = null;

/** Resolves a link's hive to one the user has opened before; links can't open arbitrary folders. */
function resolveUri(url: string): UriRequest | null {
  const u = parseBasaltUri(url);
  if (!u) return null;
  const { hive: wanted, ...rest } = u;
  if (!wanted) {
    const path = hive?.root ?? (appState.lastHive && existsSync(appState.lastHive) ? appState.lastHive : null);
    return path ? { ...rest, hivePath: path } : { ...rest, hivePath: null, error: 'Open a hive in Basalt first, then try the link again.' };
  }
  const match =
    appState.recent.find((r) => r.path === resolve(wanted)) ??
    appState.recent.find((r) => r.name.toLowerCase() === wanted.toLowerCase());
  if (!match || !existsSync(match.path)) return { ...rest, hivePath: null, error: `Basalt hasn't opened a hive called “${wanted}” on this computer. Open it once, then try the link again.` };
  return { ...rest, hivePath: match.path };
}

function handleUrl(url: string) {
  const req = resolveUri(url);
  if (!req) return;
  if (win && !win.isDestroyed() && win.webContents.getURL()) {
    showMainWindow();
    win.webContents.send('app:uri', req);
  } else {
    // The window picks this up when it boots; open one if the app is running without it.
    pendingUri = req;
    if (windowsReady && (!win || win.isDestroyed())) showMainWindow();
  }
}

/** Whether the right-click menu offers the AI assistant's actions (the renderer turns this off with the assistant). */
let aiMenu = true;

/** True once startup has opened the first window; after that, a launch with no window open makes one. */
let windowsReady = false;

/** Brings the main window to the front, or opens a new one (on its start screen) if there is none. */
function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  keepOnScreen(win);
  win.show();
  win.focus();
  if (process.platform === 'darwin') app.focus({ steal: true });
}

/** Moves a window back to the middle of the nearest screen if no part of its title bar can be seen. */
function keepOnScreen(w: BrowserWindow) {
  try {
    const b = w.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const titleVisible = b.x + b.width > area.x + 40 && b.x < area.x + area.width - 40 && b.y >= area.y - 10 && b.y < area.y + area.height - 40;
    if (!titleVisible) w.center();
  } catch {
    /* no screen information yet */
  }
}

const uriArg = (argv: string[]) => argv.find((a) => /^basalt:/i.test(a));

function sendCommand(id: string) {
  const w = BrowserWindow.getFocusedWindow() ?? win;
  w?.webContents.send('app:command', id);
}

/** Closes the open hive, if any. Never throws: a hive that fails to close is still let go. */
async function closeCurrentHive() {
  closePopouts();
  // Take both before the first await: a new window can open another hive while this one closes,
  // and its flashcard store must not be closed by mistake.
  const h = hive;
  const r = review;
  hive = null;
  review = null;
  try {
    await sync.attach(null);
    r?.close();
    await h?.close();
  } catch (err) {
    console.error('Closing the hive failed', err);
  }
}

function registerIpc() {
  handle('app:recent', () => appState.recent.filter((r) => existsSync(r.path)));
  handle('app:pickFolder', async function () {
    const res = await dialog.showOpenDialog(BrowserWindow.fromWebContents(this.sender)!, { properties: ['openDirectory', 'createDirectory'], title: 'Open a folder as a hive' });
    return res.canceled ? null : res.filePaths[0];
  });
  handle('app:openHive', (path: string, opts?: { create?: boolean }) => openHive(String(path), !!opts?.create));
  handle('app:closeHive', async () => {
    await closeCurrentHive();
    appState.lastHive = null;
    await saveState();
  });
  handle('app:sampleHivePath', async () => {
    const bundled = app.isPackaged ? join(process.resourcesPath, 'sample-hive') : resolve(here, '../../../../fixtures/sample-hive');
    if (!existsSync(bundled)) return null;
    // Copy so the original stays pristine.
    // BASALT_DOCUMENTS_DIR lets tests keep the copy out of the real Documents folder.
    const dest = join(process.env.BASALT_DOCUMENTS_DIR || app.getPath('documents'), 'Basalt sample hive');
    if (!existsSync(dest)) await fs.cp(bundled, dest, { recursive: true });
    return dest;
  });
  handle('app:openExternal', (url: string) => {
    if (/^(https?|mailto):/i.test(url)) return shell.openExternal(url);
  });
  handle('app:setAiMenu', (on: boolean) => {
    aiMenu = on === true;
  });
  handle('plugins:list', () => listPlugins(pluginsDir()));
  // The marketplace (see marketplace.ts). BASALT_PLUGIN_REGISTRY may point at a local registry.json
  // (the repository's plugins/registry.json), for tests and for trying plugins before they're pushed.
  handle('plugins:catalog', async (refresh?: boolean) => {
    if (!refresh && catalog && Date.now() - catalog.at < 10 * 60_000) return catalog.list;
    const list = await loadRegistry(fetchRaw, registrySource());
    catalog = { at: Date.now(), list };
    return list;
  });
  handle('plugins:installFromCatalog', async (id: string) => {
    const source = registrySource();
    const list = catalog?.list ?? (await loadRegistry(fetchRaw, source));
    const entry = list.find((e) => e.id === String(id));
    if (!entry) throw new Error('That plugin is no longer in the plugin list.');
    return installEntry(pluginsDir(), entry, fetchRaw, /^https:\/\//.test(source) ? undefined : dirname(dirname(resolve(source))));
  });
  handle('plugins:obsidianCatalog', async (query: string, offset: number, limit: number, refresh?: boolean) => searchCommunityList(await communityList(refresh === true), String(query ?? ''), Number(offset) || 0, Number(limit) || 50));
  handle('plugins:installObsidian', async (id: string) => {
    const entry = (await communityList()).find((e) => e.id === String(id));
    if (!entry) throw new Error("That plugin is no longer in Obsidian's plugin list.");
    await installObsidianPlugin(pluginsDir(), entry, fetchGithub);
    return entry.id;
  });
  handle('plugins:reveal', async () => {
    await fs.mkdir(pluginsDir(), { recursive: true });
    await shell.openPath(pluginsDir());
  });
  handle('plugins:install', async function () {
    const parent = BrowserWindow.fromWebContents(this.sender) ?? undefined;
    const pick = await (parent ? dialog.showOpenDialog(parent, { title: 'Choose a plugin folder', properties: ['openDirectory'] }) : dialog.showOpenDialog({ title: 'Choose a plugin folder', properties: ['openDirectory'] }));
    if (pick.canceled || !pick.filePaths[0]) return null;
    const src = pick.filePaths[0];
    const raw = JSON.parse(await fs.readFile(join(src, 'manifest.json'), 'utf8').catch(() => {
      throw new Error("That folder has no manifest.json, so it isn't a Basalt plugin.");
    }));
    const id = String((raw as { id?: unknown }).id ?? '');
    const manifest = parseManifest(raw, id);
    const dest = join(pluginsDir(), manifest.id);
    if (resolve(src) === resolve(dest)) return manifest.id;
    await fs.rm(dest, { recursive: true, force: true });
    await fs.cp(src, dest, { recursive: true, filter: (f) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(f) });
    return manifest.id;
  });
  handle('plugins:remove', async (id: string) => {
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(String(id))) throw new Error('Unknown plugin');
    await shell.trashItem(join(pluginsDir(), id));
  });
  handle('app:showInFolder', (path: string) => shell.showItemInFolder(requireHive().abs(path)));
  handle('app:cliCommand', () => {
    const cli = app.isPackaged ? join(process.resourcesPath, 'cli', 'basalt.mjs') : resolve(here, '../../../../packages/cli/dist/basalt.mjs');
    return `node "${cli}"`;
  });
  // Only a hive named at launch opens by itself. Otherwise every launch starts on the start
  // screen, where the recent hives are one click away.
  handle('app:initialHive', () => {
    const arg = process.argv.find((a) => a.startsWith('--hive='))?.slice(7) ?? process.env.BASALT_HIVE;
    return arg && existsSync(arg) ? resolve(arg) : null;
  });

  handle('app:saveTextFile', async function (name: string, text: string) {
    const res = await dialog.showSaveDialog(BrowserWindow.fromWebContents(this.sender)!, { defaultPath: basename(String(name)) });
    if (res.canceled || !res.filePath) return null;
    await fs.writeFile(res.filePath, String(text));
    return res.filePath;
  });
  handle('app:openTextFile', async function (extensions: string[]) {
    const res = await dialog.showOpenDialog(BrowserWindow.fromWebContents(this.sender)!, {
      properties: ['openFile'],
      filters: [{ name: 'Basalt files', extensions: (extensions ?? []).map((e) => String(e).replace(/^\./, '')) }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const st = await fs.stat(res.filePaths[0]);
    if (st.size > 2_000_000) throw new Error('That file is too large.');
    return fs.readFile(res.filePaths[0], 'utf8');
  });
  handle('app:info', function (): AppInfo {
    const hash = decodeURIComponent(new URL(this.sender.getURL()).hash.slice(1));
    return { version: app.getVersion(), platform: process.platform, popout: hash.startsWith('popout=') ? hash.slice(7) : null };
  });
  handle('app:popout', (p: string) => {
    const path = safeRelPath(String(p));
    if (!requireHive().exists(path)) throw new Error(`No such note: ${path}`);
    createWindow(path);
  });
  handle('app:setSpellcheck', (on: boolean) => session.defaultSession.setSpellCheckerEnabled(!!on));
  handle('app:takePendingUri', () => {
    const u = pendingUri;
    pendingUri = null;
    return u;
  });
  handle('app:checkForUpdates', () => checkForUpdates());
  handle('app:installUpdate', () => installUpdate());
  handle('app:updateStatus', () => updateStatus());

  handle('sync:status', () => sync.getStatus());
  handle('sync:setServer', (url: string) => sync.setServer(String(url)));
  handle('sync:signUp', (email: string, password: string) => sync.signUp(String(email), String(password)));
  handle('sync:signIn', (email: string, password: string) => sync.signIn(String(email), String(password)));
  handle('sync:signOut', () => sync.signOut());
  handle('sync:usage', () => sync.usage());
  handle('sync:remoteHives', () => sync.remoteHives());
  handle('sync:connect', (remoteId: string | null) => sync.connect(remoteId ? String(remoteId) : null));
  handle('sync:disconnect', () => sync.disconnect());
  handle('sync:setPaused', (paused: boolean) => sync.setPaused(!!paused));
  handle('sync:now', () => sync.runNow());

  handle('hive:snapshot', () => snapshot(requireHive()));
  handle('hive:merge', (a: string, b: string) => requireHive().merge(String(a), String(b)));
  handle('hive:read', (p: string) => requireHive().read(p));
  handle('hive:readSubpath', (p: string, s?: string) => requireHive().readSubpath(p, s));
  handle('hive:write', async (p: string, t: string) => void (await requireHive().write(p, String(t))));
  handle('hive:create', (p: string, t?: string, tpl?: string) => requireHive().create(p, t ?? '', tpl ? { template: tpl } : {}));
  handle('hive:createFolder', (p: string) => requireHive().createFolder(p));
  handle('hive:rename', (a: string, b: string) => requireHive().rename(a, b));
  handle('hive:trash', (p: string) => requireHive().trash(p));
  handle('hive:toggleTask', (p: string, l: number) => requireHive().toggleTask(p, Number(l)));
  handle('hive:setProperties', (p: string, c: Record<string, unknown>) => requireHive().setProperties(p, c));
  handle('hive:backlinks', (p: string) => requireHive().backlinks(p));
  handle('hive:unlinked', (p: string) => requireHive().unlinkedMentions(p));
  handle('hive:search', (q: string) => requireHive().search(String(q), { limit: 200, matchesPerFile: 6 }));
  handle('hive:tags', () => requireHive().tags());
  handle('hive:graph', () => requireHive().graph({ includeUnresolved: true }));
  handle('hive:query', (q) => requireHive().query(q));
  handle('hive:properties', () => requireHive().properties());
  handle('hive:dailyNote', async (iso?: string) => (await requireHive().dailyNote(iso ? new Date(iso) : new Date())).path);
  handle('hive:uniqueNote', () => requireHive().uniqueNote());
  handle('hive:templates', () => requireHive().templates());
  handle('hive:saveSettings', async (patch) => {
    const saved = await requireHive().saveSettings(patch);
    if (patch && typeof patch === 'object' && 'review' in patch && review) {
      review.reparseAll();
      review.replayAll();
      broadcast('review:change', null);
    }
    return saved;
  });

  handle('review:decks', () => requireReview().decks());
  handle('review:next', (deck, skip) => requireReview().next(String(deck ?? ''), undefined, Array.isArray(skip) ? skip.map(String) : []));
  handle('review:answer', (id, rating, ms, due) => {
    const r = Number(rating);
    if (![1, 2, 3, 4].includes(r)) throw new Error('Rating must be 1 to 4.');
    return requireReview().answer(String(id), r as ReviewRating, typeof ms === 'number' ? ms : undefined, undefined, typeof due === 'number' ? due : undefined);
  });
  handle('review:undo', () => requireReview().undo());
  handle('review:noteCards', (id) => requireReview().noteCards(String(id)));
  handle('review:bury', (id) => requireReview().bury(cardIds(id)));
  handle('review:suspend', (id) => requireReview().suspend(cardIds(id)));
  handle('review:unsuspend', (ids) => requireReview().unsuspend(cardIds(ids)));
  handle('review:unbury', (ids) => requireReview().unbury(cardIds(ids)));
  handle('review:flag', (ids, f) => {
    const n = Number(f);
    if (!Number.isInteger(n) || n < 0 || n > 6) throw new Error('Flag must be 0 to 6.');
    return requireReview().flag(cardIds(ids), n as FlagNumber);
  });
  handle('review:setDue', (ids, spec) => requireReview().setDue(cardIds(ids), String(spec)));
  handle('review:forget', (ids, counts) => requireReview().forget(cardIds(ids), counts === true));
  handle('review:reposition', (ids, start, step) => requireReview().reposition(cardIds(ids), Number(start) || 0, Number(step) || 1));
  handle('review:mark', (ids) => requireReview().mark(cardIds(ids)));
  handle('review:changeDeck', (ids, deck) => requireReview().changeDeck(cardIds(ids), String(deck)));
  handle('review:cardInfo', (id) => requireReview().cardInfo(String(id)));
  handle('review:rows', (q) => requireReview().rows(String(q ?? '')));
  handle('review:stats', (opts) => {
    const o = (opts ?? {}) as { deck?: unknown; search?: unknown; range?: unknown };
    const range = ['month', 'quarter', 'year', 'all'].includes(String(o.range)) ? (o.range as StatsRange) : 'year';
    return requireReview().stats({ deck: o.deck ? String(o.deck) : undefined, search: o.search ? String(o.search) : undefined, range });
  });
  handle('review:sessions', () => requireReview().sessions());
  handle('review:saveSession', (s) => requireReview().saveSession(s as StudySession));
  handle('review:deleteSession', (id) => requireReview().deleteSession(String(id)));
  handle('review:rebuildSession', (id) => requireReview().rebuildSession(String(id)));
  handle('review:sessionNext', (id, skip) => requireReview().sessionNext(String(id), undefined, Array.isArray(skip) ? skip.map(String) : []));
  handle('review:sessionAnswer', (id, card, rating, ms, due) => {
    const r = Number(rating);
    if (![1, 2, 3, 4].includes(r)) throw new Error('Rating must be 1 to 4.');
    return requireReview().sessionAnswer(String(id), String(card), r as ReviewRating, typeof ms === 'number' ? ms : undefined, undefined, typeof due === 'number' ? due : undefined);
  });
  handle('review:optimize', (preset) =>
    // Yields between iterations so the window stays responsive while it works.
    requireReview().optimize(String(preset), () => new Promise<void>((r) => setImmediate(r))),
  );
  handle('review:noteDeck', (path) => {
    const store = requireReview();
    const p = String(path);
    const cards = store.cards().filter((c) => c.notePath === p);
    return { deck: cards[0]?.deck ?? deckOf(p, store.hive.notes.get(p)?.frontmatter ?? {}), cards: cards.length };
  });
  handle('review:evaluate', (preset) => requireReview().evaluatePreset(String(preset)));
  handle('review:simulate', (deck, o) => {
    const x = (o ?? {}) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    return requireReview().simulate(String(deck ?? ''), { days: num(x.days), newPerDay: num(x.newPerDay), reviewsPerDay: num(x.reviewsPerDay), retention: num(x.retention) });
  });
  handle('review:customStudy', (c) => requireReview().customStudy(c as CustomStudy));
  handle('review:addCards', (path, lines) => {
    if (typeof path !== 'string' || !Array.isArray(lines)) throw new Error('Expected a note path and card lines.');
    return requireReview().addCards(path, lines.map(String));
  });
  handle('review:findReplace', (raw) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    return findReplace(requireReview(), {
      query: String(r.query ?? ''),
      find: String(r.find ?? ''),
      replace: String(r.replace ?? ''),
      regex: r.regex === true,
      matchCase: r.matchCase === true,
      dryRun: r.dryRun === true,
    });
  });
  handle('review:duplicates', (q) => findDuplicates(requireReview(), String(q ?? '')));
  handle('review:duplicatesOf', (path, items) => {
    if (!Array.isArray(items)) return [];
    const store = requireReview();
    const notePath = String(path);
    return items.slice(0, 500).flatMap((it) => {
      const i = (it ?? {}) as Record<string, unknown>;
      const line = Number(i.line);
      const others = duplicatesOf(store, String(i.front ?? ''), String(i.deck ?? ''), notePath);
      return others.length ? [{ line, others }] : [];
    });
  });
  handle('review:checkMedia', () => checkMedia(requireReview()));
  handle('review:emptyCards', () => emptyCards(requireReview()));
  // Files chosen in the open dialog, by token: the renderer never names a path to read.
  const importPicks = new Map<string, string>();
  handle('review:pickImport', async function () {
    const res = await dialog.showOpenDialog(BrowserWindow.fromWebContents(this.sender)!, {
      title: 'Import flashcards',
      properties: ['openFile'],
      filters: [
        { name: 'Flashcard decks and text files', extensions: ['apkg', 'colpkg', 'cards', 'xml', 'csv', 'tsv', 'txt'] },
        { name: 'Anki decks', extensions: ['apkg', 'colpkg'] },
        { name: 'Mnemosyne files', extensions: ['cards', 'xml'] },
        { name: 'Text files', extensions: ['csv', 'tsv', 'txt'] },
      ],
    });
    const file = res.canceled ? undefined : res.filePaths[0];
    if (!file) return null;
    const token = randomUUID();
    importPicks.set(token, file);
    return { token, name: basename(file), kind: /\.(apkg|colpkg)$/i.test(file) ? 'package' : 'text' };
  });
  handle('review:importFile', async (token, raw) => {
    const file = importPicks.get(String(token));
    if (!file) throw new Error('Choose the file again.');
    const o = (raw ?? {}) as Partial<CardsImportOptions>;
    const folder = o.folder?.trim() ? safeRelPath(String(o.folder).trim().replace(/\/+$/, '')) : 'Anki';
    const summary = await importAnkiFile(requireReview(), file, {
      folder,
      layout: o.layout === 'notes' ? 'notes' : 'lines',
      scheduling: o.scheduling !== false,
      duplicates: o.duplicates === 'keep' ? 'keep' : 'skip',
      deck: o.deck?.trim() ? String(o.deck).trim() : undefined,
    });
    importPicks.delete(String(token));
    broadcast('review:change', null);
    return summary;
  });
  handle('app:savePdf', async function (name): Promise<string | null> {
    const win = BrowserWindow.fromWebContents(this.sender)!;
    const base = (String(name ?? '').replace(/[\\/:*?"<>|]/g, '-').trim() || 'Basalt').slice(0, 80);
    const res = await dialog.showSaveDialog(win, { title: 'Save PDF', defaultPath: `${base}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (res.canceled || !res.filePath) return null;
    const data = await this.sender.printToPDF({ printBackground: true, pageSize: 'A4' });
    await fs.writeFile(res.filePath, data);
    return res.filePath;
  });
  handle('review:exportCards', async function (raw): Promise<CardsExportResult | null> {
    const o = (raw ?? {}) as Partial<CardsExportRequest>;
    const store = requireReview();
    const query = String(o.query ?? '').trim();
    const cards = query ? store.search(query) : store.cards();
    if (!cards.length) throw new Error(query ? 'No cards match that search.' : 'This hive has no cards yet.');
    const csv = o.format === 'csv';
    const name = (String(o.name ?? '').replace(/[\\/:*?"<>|]/g, '-').trim() || 'Flashcards').slice(0, 80);
    const res = await dialog.showSaveDialog(BrowserWindow.fromWebContents(this.sender)!, {
      title: 'Export flashcards',
      defaultPath: `${name}.${csv ? 'txt' : 'apkg'}`,
      filters: csv ? [{ name: 'Text for Anki', extensions: ['txt', 'csv', 'tsv'] }] : [{ name: 'Anki deck', extensions: ['apkg'] }],
    });
    if (res.canceled || !res.filePath) return null;
    if (csv) {
      const { text, count } = exportCsv(store, cards);
      await fs.writeFile(res.filePath, text);
      return { path: res.filePath, notes: count, cards: count, media: 0, skipped: cards.length - count };
    }
    const { data, summary } = await exportApkg(store, cards, { scheduling: o.scheduling !== false });
    await fs.writeFile(res.filePath, data);
    return { path: res.filePath, ...summary };
  });
  handle('hive:readConfig', (n: string) => requireHive().readConfig(n));
  handle('hive:writeConfig', (n: string, d: unknown) => requireHive().writeConfig(n, d));
  handle('hive:readConfigText', (n: string) => requireHive().readConfigText(n));
  handle('hive:writeConfigText', (n: string, t: string) => requireHive().writeConfigText(n, String(t)));
  handle('hive:snippets', async () => {
    const dir = join(requireHive().root, '.basalt', 'snippets');
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.css')).sort();
    return Promise.all(names.map(async (name) => ({ name, css: await fs.readFile(join(dir, name), 'utf8') })));
  });
  handle('hive:snapshots', (p: string) => requireHive().snapshots(p));
  handle('hive:readSnapshot', (p: string, f: string) => requireHive().readSnapshot(p, f));
  handle('hive:saveAttachment', async (name: string, data: Uint8Array) => {
    const h = requireHive();
    const folder = h.settings.attachments.folder;
    return h.writeBinary(`${folder ? folder + '/' : ''}${basename(String(name)).replace(/[\\/:*?"<>|]/g, '-')}`, data);
  });

  handle('ai:presets', () => PROVIDER_PRESETS);
  handle('ai:settings', () => aiSettings());
  handle('ai:saveProvider', (p: ProviderSettings, apiKey?: string | null) => saveProvider(p, apiKey));
  handle('ai:signInOpenRouter', async () => {
    const key = await signInWithOpenRouter((url) => shell.openExternal(url));
    const preset = PROVIDER_PRESETS.find((x) => x.id === 'openrouter')!;
    const existing = ai.providers.find((x) => x.id === 'openrouter');
    const settings = await saveProvider({ id: 'openrouter', kind: preset.kind, label: 'OpenRouter', baseUrl: preset.baseUrl, model: existing?.model || 'openrouter/auto', hasKey: true }, key);
    ai.chatProvider = 'openrouter';
    await saveAi();
    return { ...settings, chatProvider: 'openrouter' };
  });
  handle('ai:detectLocal', () => detectLocalModels());
  handle('ai:useLocal', async (id: 'ollama' | 'lmstudio', model: string, embeddingModel?: string) => {
    const found = (await detectLocalModels()).find((x) => x.id === id);
    if (!found) throw new Error('That model server isn\'t running any more.');
    const preset = PROVIDER_PRESETS.find((x) => x.id === id)!;
    await saveProvider({ id, kind: preset.kind, label: preset.label, baseUrl: found.baseUrl, model: String(model), embeddingModel: embeddingModel ? String(embeddingModel) : undefined, hasKey: false });
    ai.chatProvider = id;
    if (embeddingModel) {
      ai.embeddings = id;
      semantic = null;
    }
    await saveAi();
    return aiSettings();
  });
  handle('connect:status', () => connectStatus(requireHive().name));
  handle('connect:add', (id: ConnectClientId) => connectClient(id, requireHive().name, requireHive().root));
  handle('connect:remove', (id: ConnectClientId) => disconnectClient(id, requireHive().name));
  handle('connect:launchCommand', () => mcpLaunchCommand(requireHive().root));
  handle('ai:removeProvider', async (id: string) => {
    ai.providers = ai.providers.filter((p) => p.id !== id);
    delete ai.keys[id];
    memoryKeys.delete(id);
    if (ai.chatProvider === id) ai.chatProvider = ai.providers[0]?.id ?? null;
    if (ai.embeddings === id) {
      ai.embeddings = 'builtin';
      semantic = null;
    }
    await saveAi();
    return aiSettings();
  });
  handle('ai:setChatProvider', async (id: string | null) => {
    ai.chatProvider = id;
    await saveAi();
    return aiSettings();
  });
  handle('ai:setEmbeddings', async (id: string) => {
    ai.embeddings = id;
    semantic = null;
    await saveAi();
    return aiSettings();
  });
  handle('ai:listModels', (id: string) => createProvider(providerConfig(id)).listModels());
  handle('ai:chat', function (req: ChatStart) {
    void runChat(req, this.sender);
  });
  handle('ai:cancel', (id: string) => chats.get(id)?.abort());
  handle('ai:illustrate', (req: IllustrateRequest) => illustrate(req));
  handle('ai:flashcards', (req: FlashcardsRequest) => generateFlashcards(req));
  handle('ai:cancelIllustrate', (id: string) => {
    const c = illustrations.get(id);
    illustrations.delete(id);
    c?.abort();
  });
  handle('ai:semanticSearch', async (q: string) => (await semanticIndex()).search(String(q), 20));
  handle('ai:related', async (p: string, unlinkedOnly?: boolean) => (await semanticIndex()).related(p, 8, !!unlinkedOnly));
  handle('ai:reindex', async () => {
    semantic = null;
    const idx = await semanticIndex();
    return { chunks: idx.size };
  });
}

// ---------- window ----------

function createWindow(popout?: string) {
  const w = new BrowserWindow({
    width: popout ? 760 : 1360,
    height: popout ? 820 : 860,
    minWidth: popout ? 420 : 720,
    minHeight: 480,
    title: 'Basalt',
    backgroundColor: '#fbf6ea',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // Turned on and off by the editor's spellcheck setting (session.setSpellCheckerEnabled).
      spellcheck: true,
    },
  });
  if (popout) {
    popouts.add(w);
    w.on('closed', () => popouts.delete(w));
  } else {
    win = w;
    w.on('closed', () => {
      if (win === w) win = null;
      closePopouts();
    });
  }
  // Never leave a window hidden: if the page is slow, fails to load or crashes, show it anyway
  // (and reload a crashed page) so there's always something to click.
  const reveal = (why: string) => {
    if (w.isDestroyed() || w.isVisible()) return;
    if (why !== 'ready') logLine(`Showing the window early (${why})`);
    keepOnScreen(w);
    w.show();
    if (!popout && process.platform === 'darwin') app.focus({ steal: true });
  };
  w.once('ready-to-show', () => reveal('ready'));
  w.webContents.once('did-finish-load', () => reveal('ready'));
  const fallback = setTimeout(() => reveal('the page took more than 2.5 s to draw'), 2500);
  w.once('show', () => clearTimeout(fallback));
  w.on('closed', () => clearTimeout(fallback));
  w.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
    if (!isMainFrame) return;
    logLine(`The window's page failed to load (${code} ${desc})`);
    reveal('the page failed to load');
  });
  w.webContents.on('render-process-gone', (_e, details) => {
    logLine(`The window's page stopped (${details.reason})`);
    if (w.isDestroyed() || details.reason === 'clean-exit') return;
    reveal('the page stopped');
    w.webContents.reload();
  });
  w.on('unresponsive', () => logLine('The window stopped responding'));
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // Frames (pages, PDFs) may only show hive content; a page can't navigate itself to the web.
  w.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    if (/^(basalt-page|basalt-file|basalt-plugin):/i.test(e.url) || e.url === 'about:blank' || e.url.startsWith('about:srcdoc')) return;
    e.preventDefault();
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (isDev && url.startsWith(process.env.ELECTRON_RENDERER_URL!)) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
  w.webContents.on('context-menu', (_e, params) => editableContextMenu(w.webContents, params, (id) => w.webContents.send('app:command', id), { ai: aiMenu }));
  const hash = popout ? `popout=${encodeURIComponent(popout)}` : undefined;
  if (isDev) void w.loadURL(process.env.ELECTRON_RENDERER_URL! + (hash ? `#${hash}` : ''));
  else void w.loadFile(join(here, '../renderer/index.html'), hash ? { hash } : undefined);
  if (popout) w.setTitle(`${basename(popout).replace(/\.md$/i, '')} — Basalt`);
  return w;
}

// `--mcp`: run as an MCP server for Claude Desktop, Claude Code or Codex instead of the app.
if (MCP_MODE) {
  startMcpMode();
} else {
  let stateLoaded = false;
  const earlyUrls: string[] = [];

  // One running copy: a second launch (or a basalt:// link) hands its arguments to this one.
  const primary = app.requestSingleInstanceLock();
  if (!primary) app.quit();
  app.on('second-instance', (_e, argv) => {
    const url = uriArg(argv);
    if (url) handleUrl(url);
    // Launching again while running (for example after the last window closed) shows a window.
    else if (windowsReady) showMainWindow();
  });
  // Clicking the Dock icon, or opening Basalt again from Finder or Spotlight, while it runs.
  // Registered now (not after startup) so that a click during a slow start is not lost, and it
  // also brings back a window that exists but is hidden or minimised.
  app.on('activate', (_e, hasVisibleWindows) => {
    if (windowsReady && !hasVisibleWindows) showMainWindow();
  });
  // macOS delivers links here, including the one that launched the app.
  app.on('open-url', (e, url) => {
    e.preventDefault();
    if (stateLoaded) handleUrl(url);
    else earlyUrls.push(url);
  });
  if (app.isPackaged) app.setAsDefaultProtocolClient('basalt');

  app.whenReady().then(async () => {
    if (!primary) return;
    try {
      await startup();
    } catch (err) {
      // Whatever went wrong, still open a window so there's a way in.
      logLine('Startup failed', err);
    }
    stateLoaded = true;
    const launchUrl = uriArg(process.argv);
    for (const url of [...earlyUrls, ...(launchUrl ? [launchUrl] : [])]) handleUrl(url);
    createWindow();
    windowsReady = true;
    void initUpdater((s) => broadcast('app:update', s));
  });

  async function startup() {
    // Saved settings load first, but a slow disk or a stuck keychain must not keep the window from
    // opening: after 5 seconds Basalt goes on with what it has.
    await withTimeout(Promise.all([loadState(), loadAi(), sync.load()]).then(() => undefined), 5000, 'Loading saved settings', undefined);
    app.setAboutPanelOptions({ applicationName: 'Basalt', applicationVersion: app.getVersion(), website: 'https://nabhyaraj-sonagara.github.io/Basalt/' });
    session.defaultSession.setSpellCheckerEnabled(false);

    // Attachments are served from the open hive only, with path validation.
    protocol.handle('basalt-file', async (request) => {
      try {
        const h = requireHive();
        const url = new URL(request.url);
        const rel = safeRelPath(decodeURIComponent(url.pathname.replace(/^\/+/, '')));
        // HTML only ever runs as a page (basalt-page:, sandboxed); here it's just text.
        if (/\.(x?html?|xml)$/i.test(rel)) return new Response(await fs.readFile(h.abs(rel), 'utf8'), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' } });
        return net.fetch(pathToFileURL(h.abs(rel)).toString());
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    protocol.handle(PLUGIN_SCHEME, (request) => (hive ? pluginResponse(pluginsDir(), request.url) : new Response('No hive is open', { status: 404 })));
    protocol.handle(PAGE_SCHEME, (request) => {
      if (!hive) return new Response('No hive is open', { status: 404 });
      const h = hive;
      return pageResponse((rel) => h.abs(rel), request.url);
    });

    if (!isDev) {
      session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
        if (details.url.startsWith(`${PAGE_SCHEME}:`)) return cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [PAGE_CSP] } });
        if (details.url.startsWith(`${PLUGIN_SCHEME}:`)) return cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [PLUGIN_CSP] } });
        cb({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: basalt-file: https:; font-src 'self' data:; connect-src 'self' basalt-file:; frame-src basalt-page: basalt-file: basalt-plugin:; object-src 'none'; base-uri 'none'",
            ],
          },
        });
      });
    }

    registerIpc();
    installMenu({ command: sendCommand, checkForUpdates: () => {
      checkForUpdates();
      sendCommand('show-updates');
    }, isDev });
  }

  app.on('window-all-closed', async () => {
    // Let the hive go so the next window starts fresh, and always quit (off macOS) even if closing
    // fails; a process left running with no window would swallow every later launch.
    await Promise.race([closeCurrentHive(), new Promise((r) => setTimeout(r, 3000))]);
    if (process.platform !== 'darwin') app.quit();
  });
}
