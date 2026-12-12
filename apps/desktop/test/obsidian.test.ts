import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { listPlugins, parseManifest, pluginResponse } from '../src/main/plugins';
import {
  MAIN_WRAPPED,
  SHIM_JS,
  SOURCE_FILE,
  assessObsidianPlugin,
  installObsidianPlugin,
  isObsidianManifest,
  parseCommunityList,
  searchCommunityList,
  type FetchResult,
  type ObsidianFetcher,
} from '../src/main/obsidian';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const body = (t: string, url?: string): FetchResult => ({ ok: true, status: 200, url, arrayBuffer: async () => new TextEncoder().encode(t).buffer as ArrayBuffer });
const missing: FetchResult = { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };

const manifest = { id: 'sample-plugin', name: 'Sample', version: '1.2.0', minAppVersion: '1.4.0', author: 'Someone', description: 'Does a thing.' };
const sample = readFileSync(fileURLToPath(new URL('../../../examples/obsidian-plugins/basalt-obsidian-sample/main.js', import.meta.url)), 'utf8');

describe('Obsidian plugins', () => {
  it('tells Obsidian manifests from Basalt ones', () => {
    expect(isObsidianManifest(manifest)).toBe(true);
    expect(isObsidianManifest({ id: 'a1', name: 'A', version: '1' })).toBe(false);
    expect(isObsidianManifest({ ...manifest, permissions: [] })).toBe(false);
    const m = parseManifest(manifest, 'sample-plugin');
    expect(m.permissions).toEqual(['read', 'write']);
    expect(m.main).toBe('main.js');
    expect(m.obsidian?.minAppVersion).toBe('1.4.0');
    expect(() => parseManifest({ ...manifest, id: 'Sample_Plugin' }, 'Sample_Plugin')).toThrow(/lowercase/);
    expect(() => parseManifest(manifest, 'other')).toThrow(/must match the folder/);
  });

  it('guesses how well a plugin works from its code', () => {
    expect(assessObsidianPlugin(sample, false)).toEqual({ support: 'likely', gaps: [] });
    const net = assessObsidianPlugin('this.addCommand({}); requestUrl({url})', false);
    expect(net.support).toBe('partial');
    expect(net.gaps).toEqual(['Internet access']);
    expect(assessObsidianPlugin('this.registerEditorExtension(x)', false).support).toBe('unlikely');
    expect(assessObsidianPlugin('this.addCommand({})', true).support).toBe('unlikely');
  });

  it('reads and searches the community list', () => {
    const list = parseCommunityList(
      [
        { id: 'calendar', name: 'Calendar', author: 'Liam', description: 'A calendar view', repo: 'liamcain/obsidian-calendar-plugin' },
        { id: 'Bad_Id', name: 'Bad', author: 'X', description: 'Odd id', repo: 'x/y' },
        { id: 'nope', name: 'No repo', author: 'X', description: '', repo: 'not a repo' },
        { id: 'calendar', name: 'Duplicate', author: 'X', description: '', repo: 'x/z' },
        { id: 'dataview', name: 'Dataview', author: 'Michael', description: 'Queries', repo: 'blacksmithgu/obsidian-dataview' },
      ],
      { dataview: { downloads: 900 }, calendar: { downloads: 500 }, constructor: { downloads: 1 } },
    );
    expect(list.map((e) => e.id)).toEqual(['dataview', 'calendar', 'Bad_Id']);
    expect(list.find((e) => e.id === 'Bad_Id')?.installable).toBe(false);
    expect(searchCommunityList(list, 'calendar view')).toEqual({ total: 1, entries: [list[1]] });
    expect(searchCommunityList(list, '', 1, 1).entries.map((e) => e.id)).toEqual(['calendar']);
    expect(() => parseCommunityList({}, {})).toThrow(/expected format/);
  });

  const release = (files: Record<string, string>, digests: Record<string, string> | null) => {
    const seen: string[] = [];
    const fetcher: ObsidianFetcher = async (url) => {
      seen.push(url);
      if (url === 'https://raw.githubusercontent.com/someone/sample/HEAD/manifest.json') return body(files['manifest.json']);
      if (url.startsWith('https://api.github.com/repos/someone/sample/releases/tags/')) {
        return digests ? body(JSON.stringify({ assets: Object.entries(digests).map(([name, d]) => ({ name, digest: `sha256:${d}` })) })) : missing;
      }
      const m = /^https:\/\/github\.com\/someone\/sample\/releases\/download\/1\.2\.0\/(.+)$/.exec(url);
      return m && files[m[1]] != null ? body(files[m[1]], 'https://release-assets.githubusercontent.com/x') : missing;
    };
    return { fetcher, seen };
  };
  const files = { 'manifest.json': JSON.stringify(manifest), 'main.js': sample, 'styles.css': '.x{}' };

  it("installs from the author's GitHub release and checks GitHub's checksums", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'basalt-obsidian-'));
    const { fetcher, seen } = release(files, Object.fromEntries(Object.entries(files).map(([f, t]) => [f, sha(t)])));
    const source = await installObsidianPlugin(dir, { id: 'sample-plugin', repo: 'someone/sample' }, fetcher);
    expect(source.verified).toBe('github');
    expect(source.files['main.js']).toBe(sha(sample));
    expect(seen.every((u) => /^https:\/\/(raw\.githubusercontent\.com|api\.github\.com|github\.com)\//.test(u))).toBe(true);
    const [p] = await listPlugins(dir);
    expect(p.manifest?.obsidian?.source?.repo).toBe('someone/sample');
    expect(p.manifest?.obsidian?.styles).toBe(true);
    expect(p.manifest?.obsidian?.support).toBe('likely');

    // Settings survive an update; a file that doesn't match GitHub's checksum is refused.
    writeFileSync(join(dir, 'sample-plugin', 'data.json'), '{"keep":1}');
    await installObsidianPlugin(dir, { id: 'sample-plugin', repo: 'someone/sample' }, fetcher);
    expect(readFileSync(join(dir, 'sample-plugin', 'data.json'), 'utf8')).toBe('{"keep":1}');
    const bad = release(files, { 'main.js': sha('other'), 'manifest.json': sha(files['manifest.json']) });
    await expect(installObsidianPlugin(dir, { id: 'sample-plugin', repo: 'someone/sample' }, bad.fetcher)).rejects.toThrow(/checksum/);
    expect(existsSync(join(dir, 'sample-plugin', 'main.js'))).toBe(true);
  });

  it('records hashes when GitHub publishes no checksums, and refuses what looks wrong', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'basalt-obsidian-'));
    const { fetcher } = release({ ...files, 'styles.css': undefined as unknown as string }, null);
    const source = await installObsidianPlugin(dir, { id: 'sample-plugin', repo: 'someone/sample' }, fetcher);
    expect(source.verified).toBe('none');
    expect(Object.keys(source.files).sort()).toEqual(['main.js', 'manifest.json']);
    expect(JSON.parse(readFileSync(join(dir, 'sample-plugin', SOURCE_FILE), 'utf8')).version).toBe('1.2.0');

    await expect(installObsidianPlugin(dir, { id: 'Bad_Id', repo: 'someone/sample' }, fetcher)).rejects.toThrow(/can't install/);
    await expect(installObsidianPlugin(dir, { id: 'other-plugin', repo: 'someone/sample' }, fetcher)).rejects.toThrow(/calls itself/);
    const elsewhere: ObsidianFetcher = async () => body('{}', 'https://evil.example/x');
    await expect(installObsidianPlugin(dir, { id: 'sample-plugin', repo: 'someone/sample' }, elsewhere)).rejects.toThrow(/somewhere else/);

    // A Basalt plugin with the same id is never replaced.
    mkdirSync(join(dir, 'basalt-own'));
    writeFileSync(join(dir, 'basalt-own', 'manifest.json'), JSON.stringify({ id: 'basalt-own', name: 'Own', version: '1' }));
    const own = release({ ...files, 'manifest.json': JSON.stringify({ ...manifest, id: 'basalt-own' }) }, null);
    await expect(installObsidianPlugin(dir, { id: 'basalt-own', repo: 'someone/sample' }, own.fetcher)).rejects.toThrow(/already installed/);
  });

  it('serves the frame page, the API layer and the wrapped plugin, but not its data', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'basalt-obsidian-'));
    mkdirSync(join(dir, 'sample-plugin'));
    for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, 'sample-plugin', f), t);
    writeFileSync(join(dir, 'sample-plugin', 'data.json'), '{}');
    writeFileSync(join(dir, 'sample-plugin', SOURCE_FILE), '{}');
    const page = await (await pluginResponse(dir, 'basalt-plugin://sample-plugin/')).text();
    expect(page).toContain('basalt-plugin://sdk/obsidian.js');
    // The scripts load after <body>, so document.body is not null when they run.
    expect(page.indexOf('<body>')).toBeGreaterThan(-1);
    expect(page.indexOf('<body>')).toBeLessThan(page.indexOf('basalt-plugin://sdk/obsidian.js'));
    expect(page).toContain('basalt-plugin://sample-plugin/styles.css');
    expect(page).toContain(`basalt-plugin://sample-plugin/${MAIN_WRAPPED}`);
    const wrapped = await (await pluginResponse(dir, `basalt-plugin://sample-plugin/${MAIN_WRAPPED}`)).text();
    expect(wrapped.startsWith('window.__basaltObsidianDefine(function (module, exports, require) {')).toBe(true);
    expect((await pluginResponse(dir, 'basalt-plugin://sample-plugin/data.json')).status).toBe(403);
    expect((await pluginResponse(dir, `basalt-plugin://sample-plugin/${SOURCE_FILE}`)).status).toBe(403);
    const shim = await (await pluginResponse(dir, 'basalt-plugin://sdk/obsidian.js')).text();
    expect(shim).toBe(SHIM_JS);
    expect(shim).not.toContain('__LUCIDE_ICONS__');
    expect(shim).toContain('"x":');
    expect((await pluginResponse(dir, 'basalt-plugin://sdk/obsidian.css')).headers.get('content-type')).toMatch(/text\/css/);
  });

  it('keeps the API layer free of network and Node access', () => {
    expect(SHIM_JS).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|new WebSocket|importScripts/);
    expect(() => new Function(SHIM_JS)).not.toThrow();
  });
});
