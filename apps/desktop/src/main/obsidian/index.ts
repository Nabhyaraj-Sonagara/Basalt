// Obsidian plugins in Basalt.
//
// An Obsidian community plugin is a folder with manifest.json, main.js (a CommonJS bundle that
// calls require("obsidian")) and maybe styles.css. Basalt runs it like its own plugins: in a
// sandboxed frame on basalt-plugin://<id>/ with no internet, no Node.js and no access to the disk.
// shim.js stands in for the "obsidian" module inside that frame and asks Basalt for everything by
// message; the renderer (lib/obsidianHost.ts) answers.
//
// This file: reading Obsidian manifests, the frame's page, a quick look at main.js to say how
// well a plugin is likely to work, Obsidian's community plugin list, and installs from the
// plugin author's own GitHub release.
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import shimSource from './shim.js?raw';
import shimCss from './shim.css?raw';
import lucide from './lucide-icons.json';
import type { ObsidianCatalogEntry, ObsidianInfo, ObsidianSource, ObsidianSupport } from '../../shared/api';

export type { ObsidianCatalogEntry, ObsidianInfo, ObsidianSource, ObsidianSupport };

export const SHIM_JS = shimSource.replace('__LUCIDE_ICONS__', () => JSON.stringify(lucide.icons)).replace('__LUCIDE_ALIASES__', () => JSON.stringify(lucide.aliases));
export const SHIM_CSS = shimCss;
/** The wrapped main.js is served under this name, so the frame can run it as CommonJS. */
export const MAIN_WRAPPED = '__basalt_obsidian_main.js';
export const SOURCE_FILE = '.basalt-source.json';

/** An Obsidian manifest has minAppVersion and no Basalt "permissions". */
export function isObsidianManifest(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const o = raw as Record<string, unknown>;
  return typeof o.minAppVersion === 'string' && o.permissions === undefined && o.main === undefined;
}

/** The page the plugin's frame loads: Basalt's stand-in for the "obsidian" module, then the plugin. */
export function obsidianPage(scheme: string, id: string, hasStyles: boolean): string {
  return [
    '<!doctype html><meta charset="utf-8">',
    `<link rel="stylesheet" href="${scheme}://sdk/obsidian.css">`,
    hasStyles ? `<link rel="stylesheet" href="${scheme}://${id}/styles.css">` : '',
    // The scripts go in the body, so document.body exists when the shim and the plugin load.
    '<body>',
    `<script src="${scheme}://sdk/obsidian.js"></script>`,
    `<script src="${scheme}://${id}/${MAIN_WRAPPED}"></script>`,
  ].join('');
}

/** main.js as a function the shim calls with (module, exports, require). */
export const wrapMain = (source: string) => `window.__basaltObsidianDefine(function (module, exports, require) {\n${source}\n});`;

const GAPS: [RegExp, string][] = [
  [/registerEditorExtension\s*\(/, 'Editor extensions (changes to how the editor behaves or looks)'],
  [/registerMarkdownPostProcessor\s*\(|registerMarkdownCodeBlockProcessor\s*\(/, 'Changes to how notes look in reading view'],
  [/registerEditorSuggest\s*\(/, 'Suggestions while typing'],
  [/\brequestUrl\s*\(|\bfetch\s*\(|XMLHttpRequest|WebSocket\s*\(/, 'Internet access'],
  [/require\(\s*["'](?:electron|fs|fs\/promises|child_process|os|crypto|http|https|net)["']\s*\)/, 'Desktop-only parts (Node.js and Electron)'],
  [/registerExtensions\s*\(/, 'Opening other kinds of files'],
  [/["'](?:file-menu|editor-menu|files-menu)["']/, 'Items in file and editor menus'],
  [/registerObsidianProtocolHandler\s*\(/, 'obsidian:// links'],
];

/**
 * A quick look at main.js: which features Basalt can't give the plugin. It can't see what a plugin
 * does at run time, so the answer is a guess; the frame also reports what it really missed.
 */
export function assessObsidianPlugin(main: string, isDesktopOnly: boolean): { support: ObsidianSupport; gaps: string[] } {
  const gaps = GAPS.filter(([re]) => re.test(main)).map(([, label]) => label);
  if (isDesktopOnly) return { support: 'unlikely', gaps: ['Desktop-only parts (Node.js and Electron)', ...gaps.filter((g) => !g.startsWith('Desktop-only'))] };
  // Plugins that are mostly editor extensions or reading-view changes have little left in Basalt.
  const commands = (main.match(/\baddCommand\s*\(/g) ?? []).length;
  const heavy = gaps.some((g) => g.startsWith('Editor extensions') || g.startsWith('Changes to how notes look'));
  if (heavy && commands === 0) return { support: 'unlikely', gaps };
  return { support: gaps.length ? 'partial' : 'likely', gaps };
}

const str = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** Reads the Obsidian parts of a plugin folder (styles, the code check, where it came from). */
export async function obsidianInfo(folder: string, raw: Record<string, unknown>, main: string): Promise<ObsidianInfo> {
  const isDesktopOnly = raw.isDesktopOnly === true;
  const styles = await fs
    .stat(join(folder, 'styles.css'))
    .then((s) => s.isFile())
    .catch(() => false);
  let source: ObsidianSource | undefined;
  try {
    const s = JSON.parse(await fs.readFile(join(folder, SOURCE_FILE), 'utf8'));
    if (s && typeof s.repo === 'string') source = s;
  } catch {
    /* installed by hand */
  }
  return { minAppVersion: str(raw.minAppVersion, 30), isDesktopOnly, styles, ...assessObsidianPlugin(main, isDesktopOnly), ...(source ? { source } : {}) };
}

// ---------- Obsidian's community plugin list ----------

export const COMMUNITY_URL = 'https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json';
export const STATS_URL = 'https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugin-stats.json';

/** Basalt plugin ids, which are also hostnames of basalt-plugin:// (so lowercase only). */
const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const RESERVED = new Set(['sdk', 'basalt', 'hive']);
export const canInstallId = (id: string) => ID.test(id) && !RESERVED.has(id);
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

/** Parses community-plugins.json (and the download counts), most downloaded first. */
export function parseCommunityList(list: unknown, stats: unknown): ObsidianCatalogEntry[] {
  if (!Array.isArray(list)) throw new Error("Obsidian's plugin list isn't in the expected format.");
  const s = stats && typeof stats === 'object' ? (stats as Record<string, { downloads?: unknown; updated?: unknown }>) : {};
  const seen = new Set<string>();
  const out: ObsidianCatalogEntry[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    const id = str(o.id, 80);
    const repo = str(o.repo, 201);
    const name = str(o.name, 80);
    if (!id || !repo || !name || !REPO.test(repo) || seen.has(id)) continue;
    seen.add(id);
    const st = Object.hasOwn(s, id) ? s[id] : undefined;
    out.push({
      id,
      name,
      author: str(o.author, 100) ?? '',
      description: str(o.description, 300) ?? '',
      repo,
      downloads: typeof st?.downloads === 'number' ? st.downloads : 0,
      updated: typeof st?.updated === 'number' ? st.updated : 0,
      installable: canInstallId(id),
    });
  }
  return out.sort((a, b) => b.downloads - a.downloads || a.name.localeCompare(b.name));
}

/** One page of the list, for a search ("" for all). */
export function searchCommunityList(list: ObsidianCatalogEntry[], query: string, offset = 0, limit = 50): { total: number; entries: ObsidianCatalogEntry[] } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? list.filter((e) => words.every((w) => `${e.name} ${e.author} ${e.description} ${e.id}`.toLowerCase().includes(w))) : list;
  const lim = Math.max(1, Math.min(200, limit | 0));
  const off = Math.max(0, offset | 0);
  return { total: hits.length, entries: hits.slice(off, off + lim) };
}

// ---------- installs from the plugin's GitHub release ----------

export interface FetchResult {
  ok: boolean;
  status: number;
  /** The final address after redirects, when the fetcher knows it. */
  url?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export type ObsidianFetcher = (url: string, init?: { headers?: Record<string, string> }) => Promise<FetchResult>;

const MAX_LIST = 16 * 1024 * 1024;
const MAX_FILE = 20 * 1024 * 1024;
const RELEASE_FILES = ['manifest.json', 'main.js', 'styles.css'] as const;
/** Hosts GitHub serves release files from. */
const GITHUB_HOSTS = /^(github\.com|api\.github\.com|raw\.githubusercontent\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)$/;
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

async function get(fetcher: ObsidianFetcher, url: string, max: number, headers?: Record<string, string>): Promise<Uint8Array | null> {
  let res: FetchResult;
  try {
    res = await fetcher(url, headers ? { headers } : undefined);
  } catch {
    throw new Error("Couldn't reach GitHub. Check your internet connection and try again.");
  }
  if (res.url && !GITHUB_HOSTS.test(new URL(res.url).hostname)) throw new Error('GitHub sent the download somewhere else, so Basalt stopped.');
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status}. Try again later.`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > max) throw new Error('A file of this plugin is too large.');
  return data;
}
const json = (data: Uint8Array | null): unknown => {
  if (!data) return null;
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } catch {
    return null;
  }
};

/** Downloads Obsidian's community plugin list with download counts. */
export async function loadCommunityList(fetcher: ObsidianFetcher, source?: string): Promise<ObsidianCatalogEntry[]> {
  if (source && !/^https:\/\//.test(source)) {
    const list = JSON.parse(await fs.readFile(source, 'utf8'));
    return parseCommunityList(list, {});
  }
  const [list, stats] = await Promise.all([get(fetcher, source ?? COMMUNITY_URL, MAX_LIST), get(fetcher, STATS_URL, MAX_LIST).catch(() => null)]);
  if (!list) throw new Error("Obsidian's plugin list couldn't be found. Try again later.");
  return parseCommunityList(json(list), json(stats));
}

/** The SHA-256 GitHub publishes for each file of a release, if it publishes any. */
async function releaseDigests(fetcher: ObsidianFetcher, repo: string, tag: string): Promise<Record<string, string>> {
  try {
    const data = await get(fetcher, `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, MAX_LIST, { Accept: 'application/vnd.github+json' });
    const rel = json(data) as { assets?: { name?: unknown; digest?: unknown }[] } | null;
    const out: Record<string, string> = {};
    for (const a of rel?.assets ?? []) {
      const m = typeof a.digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(a.digest) : null;
      if (typeof a.name === 'string' && m) out[a.name] = m[1];
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Installs (or updates) an Obsidian plugin the way Obsidian does: it reads the version from the
 * manifest on the repository's default branch, then downloads main.js, manifest.json and
 * styles.css from that GitHub release. Basalt checks each file against the SHA-256 GitHub
 * publishes for the release (newer releases have one) and refuses a file that doesn't match; it
 * also checks that the manifest names the same plugin and version. Files go to a temporary folder
 * first, so a failed download leaves an installed version as it was. Nothing is copied or kept
 * anywhere else: the plugin comes straight from its author.
 */
export async function installObsidianPlugin(pluginsDir: string, entry: Pick<ObsidianCatalogEntry, 'id' | 'repo'>, fetcher: ObsidianFetcher): Promise<ObsidianSource> {
  if (!canInstallId(entry.id)) throw new Error("Basalt can't install this plugin: its id has capital letters, underscores or is too long, which Basalt's plugin folders don't allow.");
  if (!REPO.test(entry.repo)) throw new Error("This plugin's GitHub repository name isn't valid.");
  const repoPath = entry.repo.split('/').map(encodeURIComponent).join('/');
  const head = json(await get(fetcher, `https://raw.githubusercontent.com/${repoPath}/HEAD/manifest.json`, 1024 * 1024)) as Record<string, unknown> | null;
  const version = str(head?.version, 40);
  if (!head || !version || !/^[A-Za-z0-9_.+-]+$/.test(version)) throw new Error("This plugin's manifest.json couldn't be read from GitHub.");
  if (head.id !== entry.id) throw new Error(`The plugin on GitHub calls itself "${String(head.id)}", not "${entry.id}", so Basalt didn't install it.`);
  const digests = await releaseDigests(fetcher, entry.repo, version);
  const files: Record<string, Uint8Array> = {};
  for (const name of RELEASE_FILES) {
    const data = await get(fetcher, `https://github.com/${repoPath}/releases/download/${encodeURIComponent(version)}/${name}`, MAX_FILE);
    if (!data) {
      if (name === 'styles.css') continue;
      throw new Error(`The plugin's release ${version} on GitHub has no ${name}.`);
    }
    const want = digests[name];
    if (want && sha256(data) !== want) throw new Error(`${name} doesn't match the checksum GitHub publishes for this release, so it wasn't installed.`);
    files[name] = data;
  }
  const manifest = json(files['manifest.json']) as Record<string, unknown> | null;
  if (!manifest || !isObsidianManifest(manifest)) throw new Error("The release's manifest.json isn't an Obsidian plugin manifest.");
  if (manifest.id !== entry.id) throw new Error(`The release calls itself "${String(manifest.id)}", not "${entry.id}", so Basalt didn't install it.`);
  if (manifest.version !== version) throw new Error(`The release says version ${String(manifest.version)}, but the plugin says ${version}. Try again in a few minutes.`);
  const verified = Object.keys(files).every((f) => digests[f]) ? 'github' : 'none';
  const source: ObsidianSource = { repo: entry.repo, version, files: Object.fromEntries(Object.entries(files).map(([f, d]) => [f, sha256(d)])), verified, installedAt: Date.now() };

  await fs.mkdir(pluginsDir, { recursive: true });
  const tmp = join(pluginsDir, `.installing-${entry.id}`);
  const dest = join(pluginsDir, entry.id);
  // Never replace a Basalt plugin that has the same id.
  const existing = await fs.readFile(join(dest, 'manifest.json'), 'utf8').then((t) => JSON.parse(t) as unknown, () => undefined);
  if (existing !== undefined && !isObsidianManifest(existing)) throw new Error(`A Basalt plugin called "${entry.id}" is already installed, so Basalt didn't install the Obsidian plugin.`);
  await fs.rm(tmp, { recursive: true, force: true });
  try {
    await fs.mkdir(tmp, { recursive: true });
    for (const [f, data] of Object.entries(files)) await fs.writeFile(join(tmp, f), data);
    await fs.writeFile(join(tmp, SOURCE_FILE), JSON.stringify(source, null, 2));
    // Keep the plugin's own settings (data.json) across updates.
    const keep = await fs.readFile(join(dest, 'data.json')).catch(() => null);
    if (keep) await fs.writeFile(join(tmp, 'data.json'), keep);
    await fs.rm(dest, { recursive: true, force: true });
    await fs.rename(tmp, dest);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
  return source;
}
