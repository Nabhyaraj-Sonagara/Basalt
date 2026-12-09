import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../..');
let dir: string;
let config: string;

// A private config folder, so the CLI's device id never touches the real one.
const run = (args: string[], input?: string) =>
  execFileSync(process.execPath, ['--import', 'tsx', join(ROOT, 'packages/cli/src/cli.ts'), '-H', dir, ...args], {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: config, APPDATA: config },
  });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'basalt-cards-'));
  config = mkdtempSync(join(tmpdir(), 'basalt-cfg-'));
  writeFileSync(join(dir, 'Geo.md'), '---\ndeck: Geography::Americas\n---\n#cards\n\nCapital of Peru :: Lima\n{{c1::Quito}} is the capital of Ecuador\n');
  writeFileSync(join(dir, 'Plain.md'), '# Plain\n');
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(config, { recursive: true, force: true });
});

describe('basalt cards and review', () => {
  it('lists cards and what is due', () => {
    const list = JSON.parse(run(['--json', 'cards', 'list']));
    expect(list.map((c: { front: string }) => c.front)).toEqual(['Capital of Peru', '[…] is the capital of Ecuador']);
    expect(run(['cards', 'due'])).toMatch(/Geography\s+2\s+0\s+0\n\s+Geography::Americas\s+2\s+0\s+0/);
    expect(JSON.parse(run(['--json', 'cards', 'due', '--deck', 'Geography::Americas'])).counts).toEqual({ new: 2, learn: 0, due: 0 });
  });

  it('adds cards to a note and tags it', () => {
    expect(run(['cards', 'add', 'Plain', 'Two plus two :: four'])).toMatch(/Added 1 card to Plain.md/);
    expect(readFileSync(join(dir, 'Plain.md'), 'utf8')).toBe('---\ntags: [cards]\n---\n# Plain\n\n## Flashcards\n\nTwo plus two :: four\n');
    expect(() => run(['cards', 'add', 'Plain', 'no card here'])).toThrow(/Not a card/);
  });

  it('studies in the terminal and logs reviews under this computer’s id', () => {
    // Show, Good; show, Again; then quit.
    const outText = run(['review', '--deck', 'Geography'], '\n3\n\n1\nq\n');
    expect(outText).toMatch(/Capital of Peru/);
    expect(outText).toMatch(/1 Again \(1m\)/);
    const id = readFileSync(join(config, 'basalt', 'device-id'), 'utf8').trim();
    expect(id).toMatch(/^cli-[0-9a-f]{12}$/);
    const logs = readdirSync(join(dir, '.basalt/review/log'));
    expect(logs).toEqual([id]);
    const stats = JSON.parse(run(['--json', 'cards', 'stats']));
    expect(stats.today).toMatchObject({ reviews: 2, again: 1 });
    expect(readFileSync(join(dir, 'Geo.md'), 'utf8')).toMatch(/Capital of Peru :: Lima \^c-[a-z0-9]+\n/);
    expect(run(['cards', 'list', 'is:learn'])).toMatch(/learning/);
  });

  it('exports an Anki deck and text, and imports them into another hive', () => {
    const files = mkdtempSync(join(tmpdir(), 'basalt-anki-cli-'));
    try {
      const apkg = join(files, 'geo.apkg');
      expect(run(['cards', 'export', apkg, '--deck', 'Geography'])).toMatch(/Wrote 2 cards \(2 notes, 0 media files\)/);
      const txt = join(files, 'geo.txt');
      expect(JSON.parse(run(['--json', 'cards', 'export', txt, '-q', 'Peru'])).cards).toBe(1);
      expect(readFileSync(txt, 'utf8')).toContain('Capital of Peru\tLima\tGeography::Americas\t');
      const before = dir;
      const counts = JSON.parse(run(['--json', 'cards', 'due', '--deck', 'Geography'])).counts;
      dir = mkdtempSync(join(tmpdir(), 'basalt-cards-in-'));
      try {
        expect(run(['cards', 'import', apkg])).toMatch(/Imported 2 cards from 2 notes \(2 as card lines, 0 as notes\) into Anki\/\.\n2 past reviews kept\./);
        expect(JSON.parse(run(['--json', 'cards', 'due'])).counts).toEqual(counts);
        const again = JSON.parse(run(['--json', 'cards', 'import', apkg]));
        expect(again).toMatchObject({ notes: 0, skipped: 2 });
        expect(JSON.parse(run(['--json', 'cards', 'import', txt, '--deck', 'Other'])).skipped).toBe(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        dir = before;
      }
    } finally {
      rmSync(files, { recursive: true, force: true });
    }
  });

  it('simulates the coming days and explains when there is too little to optimize', () => {
    const sim = JSON.parse(run(['--json', 'cards', 'simulate', '--days', '30', '--new', '5']));
    expect(sim.days).toHaveLength(30);
    expect(sim.days[0].news).toBeGreaterThan(0);
    expect(run(['cards', 'simulate', '--days', '30'])).toMatch(/30 days: \d+ cards studied/);
    expect(run(['cards', 'optimize'])).toMatch(/Default: Optimizing needs at least 50 reviews/);
  });
});
