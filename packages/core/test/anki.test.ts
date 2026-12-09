import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AnkiFormatError,
  convertField,
  exportApkg,
  exportCsv,
  importAnkiFile,
  parseDelimited,
  planAnkiImport,
  readAnkiCsv,
  readAnkiPackage,
  type AnkiCollection,
  type AnkiModel,
} from '../src/anki';
import { builtinCardType } from '../src/card-types';
import { Hive } from '../src/hive';
import { ReviewStore } from '../src/review-store';

const T0 = new Date(2026, 0, 5, 9).getTime();
const DAY = 86400000;

const BASIC: AnkiModel = {
  id: '1',
  name: 'Basic',
  type: 0,
  fields: ['Front', 'Back'],
  templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' }],
  css: '.card { color: black; background-color: white; }',
  sortf: 0,
};
const REVERSED: AnkiModel = {
  ...BASIC,
  id: '2',
  name: 'Basic (and reversed card)',
  templates: [BASIC.templates[0], { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{FrontSide}}<hr id=answer>{{Front}}' }],
};
const CLOZE: AnkiModel = { id: '3', name: 'Cloze', type: 1, fields: ['Text', 'Back Extra'], templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Back Extra}}' }], css: '', sortf: 0 };
const VOCAB: AnkiModel = {
  id: '4',
  name: 'Vocab',
  type: 0,
  fields: ['Word', 'Meaning', 'Audio'],
  templates: [
    { name: 'Recognise', qfmt: '{{Word}}{{Audio}}', afmt: '{{FrontSide}}<hr id=answer>{{Meaning}}' },
    { name: 'Recall', qfmt: '{{Meaning}}', afmt: '{{FrontSide}}<hr id=answer>{{Word}}' },
  ],
  css: '.card { font-size: 24px; color: black; }',
  sortf: 0,
};

const card = (id: number, nid: number, ord = 0, more: Partial<AnkiCollection['cards'][0]> = {}) => ({ id, nid, did: '10', ord, type: 0, queue: 0, due: id, ivl: 0, reps: 0, lapses: 0, flags: 0, ...more });

function collection(): AnkiCollection {
  return {
    crt: 1700000000,
    schedVer: 2,
    models: new Map([BASIC, REVERSED, CLOZE, VOCAB].map((m) => [m.id, m])),
    decks: new Map([['10', 'Languages::French']]),
    notes: [
      { id: 1001, guid: 'g1', mid: '1', tags: [], fields: ['chat', 'cat'] },
      { id: 1002, guid: 'g2', mid: '2', tags: [], fields: ['chien', 'dog'] },
      { id: 1003, guid: 'g3', mid: '3', tags: [], fields: ['Paris is the {{c1::capital}} of {{c2::France}}', ''] },
      { id: 1004, guid: 'g4', mid: '4', tags: ['verbs'], fields: ['manger', 'to eat', '[sound:manger.mp3]'] },
      { id: 1005, guid: 'g5', mid: '1', tags: ['hard'], fields: ['<b>maison</b>', 'house<br>home'] },
      { id: 1006, guid: 'g6', mid: '1', tags: [], fields: ['a :: b', 'c'] },
    ],
    cards: [
      card(2001, 1001, 0, { type: 2, queue: 2, due: 30, ivl: 10, reps: 2, flags: 2 }),
      card(2002, 1002, 0, { due: 1 }),
      card(2003, 1002, 1, { due: 2, queue: -1 }),
      card(2004, 1003, 0, { due: 3 }),
      card(2005, 1003, 1, { due: 4 }),
      card(2006, 1004, 0, { due: 5 }),
      card(2007, 1004, 1, { due: 6 }),
      card(2008, 1005, 0, { due: 7 }),
      card(2009, 1006, 0, { due: 8 }),
    ],
    revlog: [
      { id: T0 - 10 * DAY, cid: 2001, ease: 3, ivl: -600, type: 0, time: 4000 },
      { id: T0 - 9 * DAY, cid: 2001, ease: 3, ivl: 10, type: 0, time: 3000 },
      { id: T0 - 8 * DAY, cid: 2001, ease: 0, ivl: 10, type: 4, time: 0 },
    ],
    media: new Map([['manger.mp3', new Uint8Array([1, 2, 3])]]),
  };
}

describe('Anki CSV', () => {
  it('splits quoted fields with separators, quotes and new lines', () => {
    expect(parseDelimited('a,"b, ""c""",d\n"multi\nline",x\n\n', ',')).toEqual([
      ['a', 'b, "c"', 'd'],
      ['multi\nline', 'x'],
    ]);
  });

  it('reads Anki’s header lines', () => {
    const col = readAnkiCsv('#separator:tab\n#html:true\n#tags:imported\n#deck column:3\n#tags column:4\nchat\tcat\tFrench\tanimal noun\nchien\t"dog\tor hound"\t\t\n', { deck: 'Fallback', now: T0 });
    expect(col.notes.map((n) => n.fields)).toEqual([
      ['chat', 'cat'],
      ['chien', 'dog\tor hound'],
    ]);
    expect(col.notes.map((n) => n.deck)).toEqual(['French', 'Fallback']);
    expect(col.notes[0].tags).toEqual(['imported', 'animal', 'noun']);
    expect(col.notes.map((n) => n.id)).toEqual([T0, T0 + 1]);
    expect([...col.models.values()][0].name).toBe('Basic');
  });

  it('guesses the separator and uses a named note type', () => {
    const vocab = { ...builtinCardType('Basic')!, name: 'Vocab', fields: ['Word', 'Meaning', 'Example'] };
    const semi = readAnkiCsv('#notetype:Vocab\nun; one; un chat\ndeux; two;\n', { types: (n) => (n === 'Vocab' ? vocab : undefined) });
    expect(semi.notes[0].fields).toEqual(['un', ' one', ' un chat']);
    expect([...semi.models.values()][0].fields).toEqual(['Word', 'Meaning', 'Example']);
    const extra = readAnkiCsv('a,b,c,d\n');
    // Without a note type rows are Basic notes; extra columns join the back rather than being lost.
    expect(extra.notes[0].fields).toEqual(['a', 'b<br>c<br>d']);
  });
});

describe('planning an Anki import', () => {
  it('converts Anki HTML', () => {
    expect(convertField('[sound:a b.mp3] <img src="pic%201.png"> \\(x^2\\) and \\[y\\]&nbsp;!', 'inline', 'M')).toBe('![[M/a b.mp3]] ![[M/pic 1.png]] $x^2$ and $$y$$ !');
    expect(convertField('<img src="https://x.org/a.png">', 'inline', 'M')).toBe('<img src="https://x.org/a.png">');
    expect(convertField('<div>one</div><div>two</div>a<br>b', 'block', 'M')).toBe('one\ntwo\na\nb');
    expect(convertField('<div>one</div><div>two</div>', 'inline', 'M')).toBe('one<br>two');
  });

  it('writes simple notes as card lines and the rest as notes with a card type', () => {
    const plan = planAnkiImport(collection(), { now: T0 });
    const deckFile = plan.files.find((f) => f.path === 'Anki/Languages/French.md')!;
    expect(deckFile.text).toContain('deck: "Languages::French"\ntags: [cards]');
    expect(deckFile.text).toContain('chat :: cat ^c-rt');
    expect(deckFile.text).toContain('chien ::: dog ^c-ru');
    expect(deckFile.text).toContain('Paris is the {{c1::capital}} of {{c2::France}} ^c-rv');
    // Tagged notes share a file with their tags; `a :: b` can't sit on one line.
    const hard = plan.files.find((f) => f.path === 'Anki/Languages/French (hard).md')!;
    expect(hard.text).toContain('tags: [cards, hard]');
    expect(hard.text).toContain('<b>maison</b> :: house<br>home ^c-rx');
    expect(plan.summary).toMatchObject({ notes: 6, lines: 4, noteFiles: 2, cards: 9, media: 1, reviews: 2, skipped: 0 });
    expect(plan.summary.warnings.join(' ')).toMatch(/1 note had text/);
    const verb = plan.files.find((f) => f.path === 'Anki/Languages/French/manger.md')!;
    expect(verb.text).toBe('---\ncardtype: Vocab\ndeck: "Languages::French"\ncard-id: c-rw\ntags: [verbs]\nanki-guid: "g4"\n---\n\n## Word\n\nmanger\n\n## Meaning\n\nto eat\n\n## Audio\n\n![[Attachments/Anki/manger.mp3]]\n');
    const odd = plan.files.find((f) => f.path === 'Anki/Languages/French/a -- b.md')!;
    // A note of Anki's Basic type uses Basalt's Basic rather than a new card type.
    expect(odd.text).toContain('cardtype: Basic\n');
    expect(odd.text).toContain('## Front\n\na :: b\n');
    expect(plan.cardTypes.map((t) => t.path)).toEqual(['Card types/Vocab.md']);
    expect(plan.cardTypes[0].text).not.toMatch(/color: black/);
    expect(plan.media.map((m) => m.path)).toEqual(['Attachments/Anki/manger.mp3']);
  });

  it('turns the review log, suspensions, flags and new card order into events', () => {
    const plan = planAnkiImport(collection(), { now: T0 });
    expect(plan.device).toMatch(/^import-[a-z0-9]+$/);
    const of = (card: string) => plan.events.filter((e) => e.card === card).map((e) => e.k + ('r' in e ? e.r : ''));
    expect(of('c-rt')).toEqual(['review3', 'review3', 'flag']);
    expect(of('c-ru')).toEqual(['reposition']);
    expect(of('c-ru/r')).toEqual(['reposition', 'suspend']);
    expect(of('c-rv/c2')).toEqual(['reposition']);
    expect(of('c-rw/t1')).toEqual(['reposition']);
    expect(planAnkiImport(collection(), { now: T0, scheduling: false }).events).toEqual([]);
    // The first scheduler's learning Easy was its button 3.
    expect(planAnkiImport({ ...collection(), schedVer: 1 }, { now: T0 }).events.filter((e) => e.k === 'review').map((e) => ('r' in e ? e.r : 0))).toEqual([4, 4]);
  });

  it('skips notes already imported and duplicates, and renames clashing card types', () => {
    const plan = planAnkiImport(collection(), {
      now: T0,
      existingKeys: new Set(['c-rt']),
      existingFronts: new Set(['Languages/French\u0000chien']),
      existingTypes: new Map([['vocab', { ...builtinCardType('Basic')!, name: 'Vocab', path: 'Card types/Vocab.md' }]]),
    });
    expect(plan.summary.skipped).toBe(2);
    expect(plan.summary.cardTypes).toEqual(['Vocab (Anki)']);
    expect(plan.files.some((f) => f.text.includes('cardtype: Vocab (Anki)'))).toBe(true);
    expect(planAnkiImport(collection(), { existingFronts: new Set(['Languages/French\u0000chien']), duplicates: 'keep' }).summary.skipped).toBe(0);
    const notes = planAnkiImport(collection(), { layout: 'notes', now: T0 });
    expect(notes.summary.lines).toBe(0);
    expect(notes.summary.cardTypes).toEqual(['Vocab']);
  });
});

describe('Anki packages', () => {
  let dir: string;
  let hive: Hive;
  let store: ReviewStore;
  let now = T0;
  beforeEach(async () => {
    now = T0;
    dir = mkdtempSync(join(tmpdir(), 'basalt-anki-'));
    mkdirSync(join(dir, 'Attachments'));
    writeFileSync(join(dir, 'Attachments', 'chat.mp3'), Buffer.from([9, 9, 9]));
    writeFileSync(
      join(dir, 'French.md'),
      '---\ndeck: Languages::French\n---\n#cards #animals\n\nchat :: **cat** ![[chat.mp3]]\nchien ::: dog\nParis is the {{c1::capital}} of {{c2::France}}\nThe area is $\\pi r^2$ :: yes\n',
    );
    hive = await Hive.open(dir);
    store = new ReviewStore(hive, 'dev1', () => now);
    await store.load();
  });
  afterEach(async () => {
    store.close();
    await hive.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('exports a package and reads it back with the same cards and schedule', async () => {
    const chat = store.cards().find((c) => c.front.startsWith('chat'))!;
    const id = await store.answer(chat.id, 3, 5000);
    now += 11 * 60000;
    await store.answer(id, 3, 4000);
    await store.suspend(store.cards().find((c) => c.kind === 'cloze' && c.ord === 2)!.id);
    const due = store.cardInfo(id)!.due!;

    const { data, summary } = await exportApkg(store, store.cards(), { now });
    expect(summary).toEqual({ notes: 4, cards: 6, media: 1, skipped: 0 });
    const files = unzipSync(data);
    expect(JSON.parse(new TextDecoder().decode(files.media))).toEqual({ 0: 'chat.mp3' });

    const col = await readAnkiPackage(data);
    expect([...col.decks.values()].sort()).toEqual(['Default', 'Languages', 'Languages::French']);
    expect([...col.models.values()].map((m) => m.name).sort()).toEqual(['Basic', 'Basic (and reversed card)', 'Cloze']);
    const fields = col.notes.map((n) => n.fields[0]);
    expect(fields).toContain('chat');
    expect(col.notes.find((n) => n.fields[0] === 'chat')!.fields[1]).toBe('<strong>cat</strong> [sound:chat.mp3]');
    expect(col.notes.find((n) => n.fields[0].startsWith('The area'))!.fields[0]).toBe('The area is \\(\\pi r^2\\)');
    expect(col.notes.find((n) => n.fields[0].startsWith('Paris'))!.fields[0]).toBe('Paris is the {{c1::capital}} of {{c2::France}}');
    expect(col.revlog.map((r) => r.ease)).toEqual([3, 3]);
    const reviewed = col.cards.find((c) => c.reps === 2)!;
    expect(reviewed.type).toBe(2);
    expect(col.crt + reviewed.due * 86400).toBe(Math.floor(new Date(due).setHours(4, 0, 0, 0) / 1000) + (new Date(due).getHours() < 4 ? -86400 : 0));
    expect(col.cards.filter((c) => c.queue === -1)).toHaveLength(1);

    // Into another hive: the same cards, due on the same day.
    const other = mkdtempSync(join(tmpdir(), 'basalt-anki-in-'));
    const file = join(other, 'French.apkg');
    writeFileSync(file, data);
    const hive2 = await Hive.open(other);
    const store2 = new ReviewStore(hive2, 'dev2', () => now);
    await store2.load();
    try {
      const got = await importAnkiFile(store2, file, { now });
      expect(got).toMatchObject({ notes: 4, cards: 6, lines: 4, media: 1, reviews: 2, skipped: 0 });
      expect(readFileSync(join(other, 'Attachments/Anki/chat.mp3'))).toEqual(Buffer.from([9, 9, 9]));
      expect(store2.cards()).toHaveLength(6);
      expect(store2.counts('')).toEqual(store.counts(''));
      const back = store2.cards().find((c) => c.front.startsWith('chat'))!;
      const info = store2.cardInfo(back.id)!;
      expect(info.state).toBe('review');
      expect(new Date(info.due!).toDateString()).toBe(new Date(due).toDateString());
      expect(readdirSync(join(other, '.basalt/review/log')).some((d) => d.startsWith('import-'))).toBe(true);
      // Importing the same file again adds nothing.
      expect(await importAnkiFile(store2, file, { now })).toMatchObject({ notes: 0, skipped: 4 });
      expect(store2.cards()).toHaveLength(6);
    } finally {
      store2.close();
      await hive2.close();
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('exports card type notes as their own note type', async () => {
    await hive.write('Card types/Vocab.md', '---\nfields: [Word, Meaning]\n---\n## Front\n\n{{Word}}\n\n## Back\n\n{{FrontSide}}<hr id=answer>{{Meaning}}\n\n## Reverse front\n\n{{Meaning}}\n\n## Reverse back\n\n{{Word}}\n');
    await hive.write('manger.md', '---\ncardtype: Vocab\nword: manger\nmeaning: to *eat*\n---\n');
    const cards = store.cards().filter((c) => c.notePath === 'manger.md');
    const { data, summary } = await exportApkg(store, cards, { now, scheduling: false });
    expect(summary).toMatchObject({ notes: 1, cards: 2 });
    const col = await readAnkiPackage(data);
    const model = [...col.models.values()][0];
    expect(model.name).toBe('Vocab');
    expect(model.templates.map((t) => t.name)).toEqual(['Card 1', 'Reverse']);
    expect(col.notes[0].fields).toEqual(['manger', 'to <em>eat</em>']);
    expect(col.cards.map((c) => c.ord).sort()).toEqual([0, 1]);
    // In CSV, the note goes once, as its fields.
    expect(exportCsv(store, cards).text.split('\n').slice(5, -1)).toEqual(['manger\tto *eat*\tDefault\t']);
  });

  it('exports CSV Anki can read back', async () => {
    const { text, count } = exportCsv(store, store.cards());
    expect(count).toBe(4);
    expect(text.split('\n').slice(0, 5)).toEqual(['#separator:tab', '#html:false', '#columns:Front\tBack\tDeck\tTags', '#deck column:3', '#tags column:4']);
    const col = readAnkiCsv(text);
    expect(col.notes.map((n) => n.deck)).toEqual(['Languages::French', 'Languages::French', 'Languages::French', 'Languages::French']);
    expect(col.notes[0].fields).toEqual(['chat', '**cat** ![[chat.mp3]]']);
    expect(col.notes[0].tags).toEqual(['animals']);
  });

  it('explains files it can’t read', async () => {
    await expect(readAnkiPackage(strToU8('not a zip'))).rejects.toThrow(AnkiFormatError);
    await expect(readAnkiPackage(zipSync({ 'collection.anki21b': new Uint8Array([1]), media: new Uint8Array() }))).rejects.toThrow(/Support older Anki versions/);
    await expect(readAnkiPackage(zipSync({ media: strToU8('{}') }))).rejects.toThrow(/no collection/);
  });
});
