// The plugin marketplace: a list of plugins (registry.json) kept in the Basalt repository, and
// installs from it. Every file a plugin has is listed in the registry with its SHA-256, so what
// lands in .basalt/plugins is byte for byte what was reviewed in the repository; a file that
// doesn't match is refused. Files come only from raw.githubusercontent.com, pinned to the repo
// and ref the registry names. Installed plugins start off, like any other plugin.
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { safeRelPath } from '@basalt/core';
import { PERMISSIONS, parseManifest, type PluginPermission } from './plugins';
import { pageContentType } from './pages';

export const REGISTRY_URL = 'https://raw.githubusercontent.com/Nabhyaraj-Sonagara/Basalt/main/plugins/registry.json';
const RAW_HOST = 'raw.githubusercontent.com';
const MAX_FILE = 2 * 1024 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
const MAX_FILES = 40;

export interface RegistryEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  permissions: PluginPermission[];
  panel: boolean;
  tags: string[];
  /** GitHub "owner/name" that holds the plugin. */
  repo: string;
  /** Branch, tag or commit to download from. */
  ref: string;
  /** Folder of the plugin in that repo. */
  path: string;
  /** Every file of the plugin (relative to `path`) and its SHA-256 in hex. */
  files: Record<string, string>;
}

export type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const REF = /^[A-Za-z0-9_./-]{1,100}$/;
const SHA = /^[0-9a-f]{64}$/;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Checks one entry; returns null for anything malformed, so one bad entry can't hide the rest. */
export function parseEntry(raw: unknown): RegistryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = text(o.id, 41);
  const repo = text(o.repo, 201);
  const ref = text(o.ref, 100);
  const name = text(o.name, 60);
  const version = text(o.version, 30);
  if (!ID.test(id) || !REPO.test(repo) || !REF.test(ref) || ref.includes('..') || !name || !version) return null;
  let path = '';
  try {
    path = o.path ? safeRelPath(String(o.path)) : '';
  } catch {
    return null;
  }
  const files: Record<string, string> = {};
  if (!o.files || typeof o.files !== 'object') return null;
  const list = Object.entries(o.files as Record<string, unknown>);
  if (!list.length || list.length > MAX_FILES) return null;
  for (const [f, sha] of list) {
    let rel: string;
    try {
      rel = safeRelPath(f);
    } catch {
      return null;
    }
    if (typeof sha !== 'string' || !SHA.test(sha)) return null;
    if (rel !== 'manifest.json' && !pageContentType(rel)) return null;
    files[rel] = sha;
  }
  if (!files['manifest.json']) return null;
  const perms = Array.isArray(o.permissions) ? o.permissions.filter((p): p is PluginPermission => PERMISSIONS.includes(p as PluginPermission)) : [];
  const tags = Array.isArray(o.tags) ? o.tags.map((t) => text(t, 24).toLowerCase()).filter(Boolean).slice(0, 6) : [];
  return { id, name, version, description: text(o.description, 300), author: text(o.author, 100), permissions: [...new Set(perms)], panel: o.panel === true, tags, repo, ref, path, files };
}

/** Parses registry.json: `{ "basaltRegistry": 1, "plugins": [...] }`. Duplicated ids keep the first. */
export function parseRegistry(raw: unknown): RegistryEntry[] {
  if (!raw || typeof raw !== 'object' || (raw as { basaltRegistry?: unknown }).basaltRegistry !== 1) throw new Error("The plugin list isn't in a format this version of Basalt knows. Update Basalt and try again.");
  const plugins = (raw as { plugins?: unknown }).plugins;
  if (!Array.isArray(plugins)) throw new Error('The plugin list is empty.');
  const seen = new Set<string>();
  const out: RegistryEntry[] = [];
  for (const p of plugins.slice(0, 1000)) {
    const e = parseEntry(p);
    if (e && !seen.has(e.id)) {
      seen.add(e.id);
      out.push(e);
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Where one file of a plugin is downloaded from. */
export function fileUrl(e: Pick<RegistryEntry, 'repo' | 'ref' | 'path'>, file: string): string {
  const parts = [...e.repo.split('/'), ...e.ref.split('/'), ...(e.path ? e.path.split('/') : []), ...file.split('/')];
  const url = `https://${RAW_HOST}/${parts.map(encodeURIComponent).join('/')}`;
  if (new URL(url).hostname !== RAW_HOST) throw new Error('Plugins can only be downloaded from GitHub.');
  return url;
}

export const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

async function download(fetcher: Fetcher, url: string, max: number): Promise<Uint8Array> {
  let res;
  try {
    res = await fetcher(url);
  } catch {
    throw new Error("Couldn't reach GitHub. Check your internet connection and try again.");
  }
  if (!res.ok) throw new Error(res.status === 404 ? 'A file of this plugin is missing on GitHub. Try again in a few minutes.' : `GitHub answered ${res.status}. Try again later.`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > max) throw new Error('A file of this plugin is too large.');
  return data;
}

/** Downloads and checks registry.json. A local path (for tests and offline work) is read from disk. */
export async function loadRegistry(fetcher: Fetcher, source = REGISTRY_URL): Promise<RegistryEntry[]> {
  const data = /^https:\/\//.test(source) ? await download(fetcher, source, MAX_TOTAL) : new Uint8Array(await fs.readFile(source));
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(data));
  } catch {
    throw new Error("The plugin list couldn't be read. Try again later.");
  }
  return parseRegistry(json);
}

/**
 * Installs (or updates) a plugin from the registry into `pluginsDir/<id>`. Each file must match
 * its hash, and the manifest must agree with the entry. Files are written to a temporary folder
 * first, so a failed download leaves an installed version as it was. `localRoot` reads the files
 * from a folder on disk (the repository) in place of GitHub, for tests.
 */
export async function installEntry(pluginsDir: string, e: RegistryEntry, fetcher: Fetcher, localRoot?: string): Promise<string> {
  const files: Record<string, Uint8Array> = {};
  let total = 0;
  for (const [file, want] of Object.entries(e.files)) {
    const data = localRoot ? new Uint8Array(await fs.readFile(join(localRoot, e.path, file))) : await download(fetcher, fileUrl(e, file), MAX_FILE);
    total += data.byteLength;
    if (total > MAX_TOTAL) throw new Error('This plugin is too large.');
    if (sha256(data) !== want) throw new Error(`${file} doesn't match the plugin list, so it wasn't installed. The plugin may be changing right now; try again in a few minutes.`);
    files[file] = data;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  } catch {
    throw new Error("The plugin's manifest.json isn't valid JSON.");
  }
  const manifest = parseManifest(raw, e.id);
  if (manifest.version !== e.version) throw new Error(`The plugin list says version ${e.version}, but the plugin says ${manifest.version}. Try again in a few minutes.`);
  for (const need of [manifest.main, manifest.panel].filter((f): f is string => !!f)) {
    if (!files[need]) throw new Error(`The plugin needs ${need}, but the plugin list doesn't include it.`);
  }
  await fs.mkdir(pluginsDir, { recursive: true });
  const tmp = join(pluginsDir, `.installing-${e.id}`);
  const dest = join(pluginsDir, e.id);
  await fs.rm(tmp, { recursive: true, force: true });
  try {
    for (const [file, data] of Object.entries(files)) {
      const abs = join(tmp, file);
      await fs.mkdir(join(abs, '..'), { recursive: true });
      await fs.writeFile(abs, data);
    }
    await fs.rm(dest, { recursive: true, force: true });
    await fs.rename(tmp, dest);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
  return manifest.id;
}
