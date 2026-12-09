import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  builtinCardType,
  noteFields,
  parseCardType,
  renderTemplate,
  scopeCss,
  serializeCardType,
  stripHtml,
  templateCards,
  typeDiff,
} from '../src/card-types';
import { parseCards } from '../src/cards';
import { occlusionGroups, parseOcclusion, renderOcclusion, serializeOcclusion } from '../src/occlusion';
import { Hive } from '../src/hive';
import { ReviewStore } from '../src/review-store';

const FIXTURE = resolve(__dirname, '../../../fixtures/sample-hive');

const VOCAB = `---
fields: [Word, Meaning, Example]
---
## Front

\`\`\`html
<div class="word">{{Word}}</div>
\`\`\`

## Back

\`\`\`html
{{FrontSide}}
<hr id="answer">
{{Meaning}}{{#Example}}<p class="ex">{{Example}}</p>{{/Example}}
\`\`\`

## Recognition front

{{Meaning}}

## Recognition back

{{FrontSide}}<hr>{{Word}}

## Styling

\`\`\`css
.card { font-size: 20px; }
.card .word { color: green; }
\`\`\`
`;

describe('card types', () => {
  it('reads a card type note', () => {
    const t = parseCardType(VOCAB, 'Vocab');
    expect(t.fields).toEqual(['Word', 'Meaning', 'Example']);
    expect(t.templates.map((x) => x.name)).toEqual(['Card 1', 'Recognition']);
    expect(t.templates[0].front.trim()).toBe('<div class="word">{{Word}}</div>');
    expect(t.css).toContain('.card .word');
    expect(t.cloze).toBe(false);
    // And back again.
    expect(parseCardType(serializeCardType(t), 'Vocab').templates).toEqual(t.templates);
  });

  it('reads fields from properties and sections', () => {
    const t = parseCardType(VOCAB, 'Vocab');
    const f = noteFields('---\ncardtype: Vocab\nword: chat\n---\n## Meaning\n\ncat\n\n## Example\n\nLe **chat** dort.\n', t);
    expect(f).toEqual({ Word: 'chat', Meaning: 'cat', Example: 'Le **chat** dort.' });
  });

  it('fills templates: fields, sections, FrontSide, filters and special fields', () => {
    const fields = { Word: '<b>chat</b>', Meaning: 'cat', Example: '' };
    const card = { template: 'Card 1', type: 'Vocab', deck: 'Lang/French', tags: ['fr', 'animals'], flag: 2 };
    expect(renderTemplate('{{Word}}|{{text:Word}}|{{#Example}}ex{{/Example}}|{{^Example}}none{{/Example}}', { fields, side: 'front' })).toBe('<b>chat</b>|chat||none');
    expect(renderTemplate('{{Deck}} {{Subdeck}} {{Tags}} {{Card}} {{Type}} {{CardFlag}}', { fields, side: 'front', card })).toBe('Lang::French French fr animals Card 1 Vocab flag2');
    expect(renderTemplate('{{FrontSide}}+{{Meaning}}', { fields, side: 'back', frontSide: 'Q' })).toBe('Q+cat');
    expect(renderTemplate('{{FrontSide}}', { fields, side: 'front', frontSide: 'Q' })).toBe('');
    expect(renderTemplate('{{hint:Meaning}}', { fields, side: 'front' })).toContain('data-hint>Show Meaning</a><div class="hint-body" hidden>cat</div>');
    expect(renderTemplate('{{Nope}}', { fields, side: 'front' })).toContain('No field called “Nope”');
    expect(renderTemplate('{{tts fr_FR:Word}}', { fields, side: 'front' })).toBe('<span class="tts" data-lang="fr-FR" data-voices="" data-speed="" data-text="chat"></span>');
    // Field names match case-insensitively.
    expect(renderTemplate('{{meaning}}', { fields, side: 'front' })).toBe('cat');
  });

  it('makes a card per template with something to show, and one per cloze number', () => {
    const t = parseCardType(VOCAB, 'Vocab');
    expect(templateCards(t, { Word: 'chat', Meaning: 'cat', Example: '' }).map((c) => c.ord)).toEqual([0, 1]);
    expect(templateCards(t, { Word: 'chat', Meaning: '', Example: '' }).map((c) => c.ord)).toEqual([0]);
    const optional = builtinCardType('basic (optional reversed card)')!;
    expect(templateCards(optional, { Front: 'a', Back: 'b', 'Add Reverse': '' }).length).toBe(1);
    expect(templateCards(optional, { Front: 'a', Back: 'b', 'Add Reverse': 'y' }).length).toBe(2);
    const cloze = builtinCardType('Cloze')!;
    expect(templateCards(cloze, { Text: '{{c1::a}} {{c3::b}}', 'Back Extra': '' }).map((c) => c.cloze)).toEqual([1, 3]);
  });

  it('renders cloze types and cloze type-in answers', () => {
    const cloze = builtinCardType('Cloze')!;
    const fields = { Text: '{{c1::Paris}} is in {{c2::France::country}}', 'Back Extra': 'Europe' };
    expect(renderTemplate(cloze.templates[0].front, { fields, side: 'front', cloze: 2 })).toBe('Paris is in <span class="cloze">[country]</span>');
    expect(renderTemplate(cloze.templates[0].back, { fields, side: 'back', cloze: 2 })).toContain('<span class="cloze">France</span>');
    expect(renderTemplate('{{type:cloze:Text}}', { fields, side: 'back', cloze: 1, typed: 'Paris' })).toContain('typeGood">Paris<');
  });

  it('compares typed answers character by character', () => {
    expect(typeDiff('cat', 'cat')).toBe('<div class="type-answer"><span class="typeGood">cat</span></div>');
    const d = typeDiff('cta', 'cat');
    expect(d).toContain('class="typeBad"');
    expect(d).toContain('class="typeMissed"');
    expect(stripHtml(d).replace(/\s+/g, '')).toBe('cta↓cat');
    // nc: ignores accents.
    expect(typeDiff('cafe', 'café', { ignoreAccents: true })).toContain('typeGood">café<');
    expect(typeDiff('', 'cat')).toContain('typeMissed">cat<');
    // The front shows an input.
    expect(renderTemplate('{{type:Back}}', { fields: { Back: 'x' }, side: 'front' })).toContain('data-type-answer');
  });

  it('scopes card styles to the card', () => {
    expect(scopeCss('.card { color: red }\n.card .x, .cards { }')).toBe('@scope (.card-frame) {\n:scope { color: red }\n:scope .x, .cards { }\n}');
  });

  it('parses a note of a card type into cards with their own ids', () => {
    const t = parseCardType(VOCAB, 'Vocab');
    const text = '---\ncardtype: Vocab\nword: chat\nmeaning: cat\n---\n';
    const cards = parseCards(text, 'Lang/chat.md', { cardType: (n) => (n === 'Vocab' ? t : undefined) });
    expect(cards.map((c) => [c.kind, c.ord, c.front, c.back.trim()])).toEqual([
      ['template', 0, 'chat', 'cat'],
      ['template', 1, 'cat', 'chat'],
    ]);
    expect(cards[1].id).toBe(`${cards[0].key}/t1`);
    expect(cards[0].idAt).toBe('frontmatter');
    const stable = parseCards(`---\ncardtype: Vocab\ncard-id: c-abc123\nword: chat\nmeaning: cat\n---\n`, 'x.md', { cardType: () => t });
    expect(stable.map((c) => c.id)).toEqual(['c-abc123', 'c-abc123/t1']);
    // Built-in types work without a card type note; line cards in the body are ignored.
    expect(parseCards('---\ncardtype: Basic\n---\n## Front\n\nQ\n\n## Back\n\nA :: not a card\n', 'b.md').map((c) => c.front)).toEqual(['Q']);
    // An unknown type makes no cards.
    expect(parseCards('---\ncardtype: Nope\n---\nA :: B\n', 'n.md')).toEqual([]);
  });
});

describe('image occlusion', () => {
  const BLOCK = 'image: "[[heart.png]]"\nmode: hide-all\nshapes:\n  - {shape: rect, x: 0.1, y: 0.2, w: 0.3, h: 0.1, label: Aorta}\n  - {shape: ellipse, x: 0.5, y: 0.5, w: 0.2, h: 0.2, group: 5}\n  - {shape: polygon, points: [[0.1, 0.1], [0.3, 0.1], [0.2, 0.3]], group: 5}\n  - {shape: rect, x: 0, y: 0, w: 0, h: 0.1}';

  it('reads shapes, skips empty ones, and groups them into cards', () => {
    const o = parseOcclusion(BLOCK)!;
    expect(o.image).toBe('heart.png');
    expect(o.shapes.length).toBe(3);
    expect(occlusionGroups(o)).toEqual([5, 6]);
    expect(parseOcclusion(serializeOcclusion(o))).toEqual(o);
    expect(parseOcclusion('image: x.png\nshapes: []')).toBeNull();
  });

  it('covers the asked shapes, and in hide-all mode every other shape too', () => {
    const o = parseOcclusion(BLOCK)!;
    const front = renderOcclusion(o, 5, 'front', 'file://h.png');
    expect(front.match(/io-mask io-target/g)?.length).toBe(2);
    expect(front.match(/class="io-mask"/g)?.length).toBe(1);
    const back = renderOcclusion(o, 6, 'back', 'file://h.png');
    expect(back).toContain('io-reveal');
    expect(back).toContain('Aorta');
    const one = renderOcclusion({ ...o, mode: 'hide-one' }, 5, 'front', 'u');
    expect(one.match(/class="io-mask"/g)).toBeNull();
  });

  it('finds occlusion blocks in notes, with the id on the line after', () => {
    const note = `#cards\n\n\`\`\`occlusion\n${BLOCK}\n\`\`\`\n\nQ :: A\n`;
    const cards = parseCards(note, 'a.md');
    expect(cards.map((c) => c.kind)).toEqual(['occlusion', 'occlusion', 'basic']);
    expect(cards[0].front).toBe('Image occlusion: Mask 5?');
    expect(cards[1].back).toBe('Aorta');
    expect(cards[0].idAt).toBe('after');
    const withId = parseCards(note.replace('```\n\nQ', '```\n^c-occ001\n\nQ'), 'a.md');
    expect(withId[0].id).toBe('c-occ001/o5');
  });
});

describe('card types in a hive', () => {
  let dir: string;
  let hive: Hive;
  let store: ReviewStore;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'basalt-cardtypes-'));
    cpSync(FIXTURE, dir, { recursive: true });
    mkdirSync(join(dir, 'Card types'));
    writeFileSync(join(dir, 'Card types', 'Vocab.md'), VOCAB);
    writeFileSync(join(dir, 'chat.md'), '---\ncardtype: Vocab\nword: chat\nmeaning: cat\n---\n');
    writeFileSync(join(dir, 'Heart.md'), `#cards\n\n\`\`\`occlusion\nimage: heart.png\nshapes:\n  - {shape: rect, x: 0.1, y: 0.1, w: 0.2, h: 0.2}\n\`\`\`\n`);
    hive = await Hive.open(dir);
    store = new ReviewStore(hive, 'dev1', () => new Date(2026, 0, 5, 9).getTime());
    await store.load();
  });
  afterEach(async () => {
    store.close();
    await hive.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses the hive’s card types and follows changes to them', async () => {
    expect(store.cards().filter((c) => c.notePath === 'chat.md').length).toBe(2);
    expect(store.cardTypes().map((t) => t.name)).toContain('Vocab');
    expect(store.cards().some((c) => c.notePath.startsWith('Card types/'))).toBe(false);
    // Dropping the second template drops its card.
    await hive.write('Card types/Vocab.md', VOCAB.replace(/## Recognition front[\s\S]*?(?=## Styling)/, ''));
    expect(store.cards().filter((c) => c.notePath === 'chat.md').length).toBe(1);
  });

  it('writes the id into properties for card type notes, and after the block for occlusions', async () => {
    const vocab = store.cards().find((c) => c.notePath === 'chat.md' && c.ord === 1)!;
    const id = await store.answer(vocab.id, 3);
    expect(id).toMatch(/^c-[a-z0-9]{6}\/t1$/);
    expect(readFileSync(join(dir, 'chat.md'), 'utf8')).toMatch(/^card-id: c-[a-z0-9]{6}$/m);
    expect(store.card(vocab.id)?.id).toBe(id);
    const occ = store.cards().find((c) => c.kind === 'occlusion')!;
    const oid = await store.answer(occ.id, 3);
    expect(oid).toMatch(/^c-[a-z0-9]{6}\/o1$/);
    expect(readFileSync(join(dir, 'Heart.md'), 'utf8')).toMatch(/\n```\n\^c-[a-z0-9]{6}\n/);
    expect(store.search('note:Vocab').length).toBe(2);
    expect(store.search('card:Recognition').map((c) => c.id)).toEqual([id]);
    expect(store.search('note:image*').length).toBe(1);
  });

  it('adds an image occlusion block to a note as it is', async () => {
    const n = await store.addCards('chat.md'.replace('chat', 'Heart'), ['```occlusion\nimage: b.png\nshapes:\n  - {shape: rect, x: 0, y: 0, w: 0.5, h: 0.5}\n```']);
    expect(n).toBe(2);
    expect(readFileSync(join(dir, 'Heart.md'), 'utf8')).toContain('## Flashcards\n\n```occlusion\nimage: b.png\nshapes:\n');
  });
});

describe('furigana filters', () => {
  it('puts readings over the text before each bracket', async () => {
    const { ruby } = await import('../src/card-types');
    expect(ruby('日本語[にほんご]を 話[はな]す', 'furigana')).toBe('<ruby><rb>日本語</rb><rt>にほんご</rt></ruby>を<ruby><rb>話</rb><rt>はな</rt></ruby>す');
    expect(ruby('日本語[にほんご]を 話[はな]す', 'kana')).toBe('にほんごをはなす');
    expect(ruby('<b>漢字[かんじ]</b>', 'kanji')).toBe('<b>漢字</b>');
    expect(ruby('hello[sound:a.mp3]', 'furigana')).toBe('hello[sound:a.mp3]');
  });
});
