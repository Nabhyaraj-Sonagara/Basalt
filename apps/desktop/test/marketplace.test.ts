import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileUrl, installEntry, loadRegistry, parseEntry, parseRegistry, sha256, type Fetcher } from '../src/main/marketplace';
import { listPlugins } from '../src/main/plugins';
import { fileURLToPath } from 'node:url';
import { buildRegistry } from '../../../scripts/build-plugin-registry.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const registryPath = join(repoRoot, 'plugins', 'registry.json');
const hash = (s: string) => sha256(new TextEncoder().encode(s));
const noFetch: Fetcher = async () => {
  throw new Error('no network in tests');
};
const base = { id: 'demo', name: 'Demo', version: '1.0.0', repo: 'me/plugins', ref: 'main', path: 'demo', files: { 'manifest.json': hash('{}'), 'main.js': hash('x') } };

describe('plugin marketplace', () => {
  it('keeps plugins/registry.json up to date with the plugin folders', () => {
    expect(readFileSync(registryPath, 'utf8')).toBe(buildRegistry());
  });

  it('reads the registry in the repository', async () => {
    const list = await loadRegistry(noFetch, registryPath);
    expect(list.map((p) => p.id)).toEqual(expect.arrayContaining(['word-goal', 'reading-time', 'table-of-contents', 'open-tasks']));
  });

  it('refuses malformed entries without hiding the rest', () => {
    expect(parseEntry(base)?.id).toBe('demo');
    expect(parseEntry({ ...base, id: 'Bad Id' })).toBeNull();
    expect(parseEntry({ ...base, repo: 'not a repo' })).toBeNull();
    expect(parseEntry({ ...base, ref: '../x' })).toBeNull();
    expect(parseEntry({ ...base, path: '../../etc' })).toBeNull();
    expect(parseEntry({ ...base, files: { 'main.js': hash('x') } })).toBeNull();
    expect(parseEntry({ ...base, files: { ...base.files, '../evil.js': hash('x') } })).toBeNull();
    expect(parseEntry({ ...base, files: { ...base.files, 'run.sh': hash('x') } })).toBeNull();
    expect(parseEntry({ ...base, files: { ...base.files, 'main.js': 'nothex' } })).toBeNull();
    expect(parseEntry({ ...base, permissions: ['read', 'network', 'read'] })?.permissions).toEqual(['read']);
    const list = parseRegistry({ basaltRegistry: 1, plugins: [{ ...base, name: 'Zed' }, { nope: 1 }, { ...base, id: 'alpha', name: 'Alpha' }, { ...base, name: 'Dup' }] });
    expect(list.map((p) => p.id)).toEqual(['alpha', 'demo']);
    expect(() => parseRegistry({ basaltRegistry: 2, plugins: [] })).toThrow(/Update Basalt/);
  });

  it('downloads only from raw.githubusercontent.com', () => {
    expect(fileUrl(base, 'main.js')).toBe('https://raw.githubusercontent.com/me/plugins/main/demo/main.js');
    expect(fileUrl({ ...base, path: '' }, 'sub/a b.html')).toBe('https://raw.githubusercontent.com/me/plugins/main/sub/a%20b.html');
  });

  it('installs a registry plugin and checks every file', async () => {
    const list = await loadRegistry(noFetch, registryPath);
    const dir = mkdtempSync(join(tmpdir(), 'basalt-market-'));
    const entry = list.find((p) => p.id === 'open-tasks')!;
    expect(await installEntry(dir, entry, noFetch, repoRoot)).toBe('open-tasks');
    expect(existsSync(join(dir, 'open-tasks', 'panel.html'))).toBe(true);
    const plugins = await listPlugins(dir);
    expect(plugins.find((p) => p.folder === 'open-tasks')?.manifest?.version).toBe('1.0.0');

    // A changed file is refused, and the installed copy stays as it was.
    const bad = { ...entry, files: { ...entry.files, 'main.js': hash('something else') } };
    await expect(installEntry(dir, bad, noFetch, repoRoot)).rejects.toThrow(/doesn't match/);
    expect(existsSync(join(dir, 'open-tasks', 'main.js'))).toBe(true);
  });

  it('installs over the network with the hashes from the list', async () => {
    const src = mkdtempSync(join(tmpdir(), 'basalt-src-'));
    const manifest = JSON.stringify({ id: 'demo', name: 'Demo', version: '1.0.0' });
    const files: Record<string, string> = { 'manifest.json': manifest, 'main.js': 'basalt.ui.status("hi")' };
    mkdirSync(join(src, 'demo'));
    for (const [f, t] of Object.entries(files)) writeFileSync(join(src, 'demo', f), t);
    const entry = parseEntry({ ...base, files: Object.fromEntries(Object.entries(files).map(([f, t]) => [f, hash(t)])) })!;
    const seen: string[] = [];
    const fetcher: Fetcher = async (url) => {
      seen.push(url);
      const file = url.split('/').pop()!;
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(files[file]).buffer as ArrayBuffer };
    };
    const dir = mkdtempSync(join(tmpdir(), 'basalt-market-'));
    expect(await installEntry(dir, entry, fetcher)).toBe('demo');
    expect(seen.every((u) => u.startsWith('https://raw.githubusercontent.com/me/plugins/main/demo/'))).toBe(true);
    await expect(installEntry(dir, { ...entry, version: '2.0.0' }, fetcher)).rejects.toThrow(/version 2.0.0/);
  });
});
