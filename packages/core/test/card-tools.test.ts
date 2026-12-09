import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backupReviewData, checkMedia, duplicatesOf, emptyCards, findDuplicates, findReplace } from '../src/card-tools';
import { Hive } from '../src/hive';
import { ReviewStore } from '../src/review-store';

const T0 = new Date(2026, 0, 5, 9).getTime();

describe('card tools', () => {
  let dir: string;
  let hive: Hive;
  let store: ReviewStore;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'basalt-cardtools-'));
    mkdirSync(join(dir, 'Card types'));
    mkdirSync(join(dir, 'Attachments/Anki'), { recursive: true });
    writeFileSync(join(dir, 'Attachments/Anki/used.mp3'), 'x');
    writeFileSync(join(dir, 'Attachments/Anki/stray.png'), 'x');
    writeFileSync(join(dir, 'Card types/Vocab.md'), '---\nfields: [Word, Meaning]\n---\n## Front\n\n{{Word}}\n\n## Back\n\n{{Meaning}}\n\n## Reverse front\n\n{{Meaning}}\n\n## Reverse back\n\n{{Word}}\n');
    writeFileSync(join(dir, 'French.md'), '---\ndeck: French\n---\n#cards\n\nchat :: cat ![[used.mp3]] ^c-aaaa\nChat ::: *cat* again\nUn {{c1::chat}} noir\nnot a card: chat\n');
    writeFileSync(join(dir, 'More.md'), '---\ndeck: French\n---\n#cards\n\nchien :: dog ![[missing.mp3]]\n');
    writeFileSync(join(dir, 'chat.md'), '---\ncardtype: Vocab\ndeck: French\nword: chat\nmeaning: a cat\n---\n## Notes\n\nchat chat\n');
    hive = await Hive.open(dir);
    store = new ReviewStore(hive, 'dev1', () => T0);
    await store.load();
  });
  afterEach(async () => {
    store.close();
    await hive.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('replaces only in card text, never ids, field names or other lines', async () => {
    const dry = await findReplace(store, { query: '', find: 'chat', replace: 'gato', dryRun: true });
    expect(dry).toEqual({ notes: ['French.md', 'chat.md'], replacements: 4 });
    expect(readFileSync(join(dir, 'French.md'), 'utf8')).toContain('chat :: cat');
    await findReplace(store, { query: 'deck:French', find: 'chat', replace: 'gato' });
    expect(readFileSync(join(dir, 'French.md'), 'utf8')).toBe('---\ndeck: French\n---\n#cards\n\ngato :: cat ![[used.mp3]] ^c-aaaa\ngato ::: *cat* again\nUn {{c1::gato}} noir\nnot a card: chat\n');
    // In a card type note: the property's value, not its key, and not other sections.
    expect(readFileSync(join(dir, 'chat.md'), 'utf8')).toContain('word: gato\nmeaning: a cat\n---\n## Notes\n\nchat chat\n');
    expect(store.cards().some((c) => c.front === 'gato')).toBe(true);
    // Regular expressions with groups, and matching case.
    const r = await findReplace(store, { query: '', find: 'c1::(\\w+)', replace: 'c1::$1s', regex: true });
    expect(r.replacements).toBe(1);
    expect(readFileSync(join(dir, 'French.md'), 'utf8')).toContain('Un {{c1::gatos}} noir');
    expect((await findReplace(store, { query: '', find: 'CAT', replace: 'x', matchCase: true, dryRun: true })).replacements).toBe(0);
    await expect(findReplace(store, { query: '', find: '(', replace: '', regex: true })).rejects.toThrow(/regular expression/);
  });

  it('finds notes with the same front', () => {
    const groups = findDuplicates(store);
    expect(groups).toHaveLength(1);
    expect(groups[0].front).toBe('chat');
    expect(groups[0].cards.map((c) => c.notePath).sort()).toEqual(['French.md', 'French.md', 'chat.md']);
    expect(findDuplicates(store, 'deck:German')).toEqual([]);
    expect(duplicatesOf(store, '**Chat**', 'French').map((d) => d.notePath)).toEqual(['French.md', 'French.md', 'chat.md']);
    expect(duplicatesOf(store, 'chat', 'French', 'French.md').map((d) => d.notePath)).toEqual(['chat.md']);
    expect(duplicatesOf(store, 'chat', 'German')).toEqual([]);
  });

  it('reports missing and unused media', () => {
    expect(checkMedia(store)).toEqual({ missing: [{ notePath: 'More.md', target: 'missing.mp3', line: 5 }], unused: ['Attachments/Anki/stray.png'] });
  });

  it('lists cards a note no longer makes, with their history', async () => {
    const reverse = store.cards().find((c) => c.notePath === 'chat.md' && c.ord === 1)!;
    const id = await store.answer(reverse.id, 3);
    expect(emptyCards(store)).toEqual([]);
    await hive.write('chat.md', readFileSync(join(dir, 'chat.md'), 'utf8').replace('meaning: a cat\n', ''));
    store.refresh('chat.md');
    expect(emptyCards(store)).toEqual([{ id, notePath: 'chat.md', reviews: 1 }]);
  });

  it('zips the review history once a month and keeps the last ones', async () => {
    await store.answer(store.cards()[0].id, 3);
    const first = await backupReviewData(store, T0, 2);
    expect(first).toBe('.basalt/review-backups/2026-01.zip');
    expect(await backupReviewData(store, T0 + 86400000)).toBeNull();
    const zip = unzipSync(readFileSync(join(dir, first!)));
    expect(Object.keys(zip).some((k) => /^review\/log\/dev1\/2026-01\.jsonl$/.test(k))).toBe(true);
    await backupReviewData(store, new Date(2026, 1, 3).getTime(), 2);
    await backupReviewData(store, new Date(2026, 2, 3).getTime(), 2);
    expect(readdirSync(join(dir, '.basalt/review-backups')).sort()).toEqual(['2026-02.zip', '2026-03.zip']);
    expect(existsSync(join(dir, '.basalt/review'))).toBe(true);
  });
});
