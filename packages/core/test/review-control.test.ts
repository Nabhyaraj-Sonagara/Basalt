import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hive } from '../src/hive';
import { ReviewStore } from '../src/review-store';
import {
  DEFAULT_REVIEW_SETTINGS,
  customStudySearch,
  deckTree,
  isLeechLapse,
  nextCard,
  presetFor,
  replay,
  type NamedPreset,
  type ReviewEvent,
  type ReviewSettings,
} from '../src/review';
import { reviewStats } from '../src/review-stats';
import { parseCards } from '../src/cards';

const FIXTURE = resolve(__dirname, '../../../fixtures/sample-hive');
const S = DEFAULT_REVIEW_SETTINGS;
const DAY = 86400000;
const T0 = new Date(2026, 0, 5, 9, 0, 0).getTime();
const ev = (id: string, t: number, card: string, r: 1 | 2 | 3 | 4): ReviewEvent => ({ v: 1, id, t, card, k: 'review', r });
const preset = (id: string, over: Partial<NamedPreset>): NamedPreset => ({ ...presetFor(S, ''), id, name: id, ...over });

describe('presets', () => {
  const settings: ReviewSettings = {
    ...S,
    presets: [preset('slow', { newPerDay: 1 }), preset('fast', { newPerDay: 50, retention: 0.8 })],
    deckPresets: { Lang: 'slow', 'Lang/French': 'fast', Old: '' },
  };

  it('uses the nearest deck with a preset, else Default', () => {
    expect(presetFor(settings, 'Lang/French/Verbs').name).toBe('fast');
    expect(presetFor(settings, 'Lang/German').name).toBe('slow');
    expect(presetFor(settings, 'Old').name).toBe('Default');
    expect(presetFor(settings, 'Other').name).toBe('Default');
    // 'default' on a subdeck opts it out of its parent's preset.
    expect(presetFor({ ...settings, deckPresets: { ...settings.deckPresets, 'Lang/Latin': 'default' } }, 'Lang/Latin/Nouns').name).toBe('Default');
  });

  it("caps a parent deck by its own limit over its subdecks' limited counts", () => {
    const cards = [
      ...parseCards('a :: 1\nb :: 2\nc :: 3', 'Lang/German/n.md'),
      ...parseCards('d :: 4\ne :: 5', 'Lang/French/n.md'),
    ];
    const tree = deckTree({ cards, states: new Map(), reviews: [], settings, now: T0 });
    const lang = tree.find((d) => d.path === 'Lang')!;
    const french = lang.children.find((d) => d.name === 'French')!;
    const german = lang.children.find((d) => d.name === 'German')!;
    expect(french.new).toBe(2);
    expect(french.preset).toBe('fast');
    expect(german.new).toBe(1); // German inherits "slow" from Lang
    expect(lang.new).toBe(1); // Lang's own limit caps both
  });

  it('schedules each card with its deck’s retention', () => {
    const [x] = parseCards('x :: 1', 'Lang/French/n.md');
    const [y] = parseCards('y :: 1', 'Other/n.md');
    const events = [ev('A:1', T0, x.id, 4), ev('A:2', T0, y.id, 4), ev('A:3', T0 + 30 * DAY, x.id, 3), ev('A:4', T0 + 30 * DAY, y.id, 3)];
    const decks = new Map([
      [x.id, x.deck],
      [y.id, y.deck],
    ]);
    const { states } = replay(events, settings, (id) => decks.get(id));
    // Lower desired retention means longer intervals.
    expect(states.get(x.id)!.fsrs.scheduled_days).toBeGreaterThan(states.get(y.id)!.fsrs.scheduled_days);
  });

  it('new cards respect the review limit unless told to ignore it', () => {
    const cards = parseCards('a :: 1\nb :: 2', 'D/n.md');
    const tight: ReviewSettings = { ...S, reviewsPerDay: 0 };
    expect(nextCard({ cards, states: new Map(), reviews: [], settings: tight, now: T0 }, '')).toBeNull();
    expect(nextCard({ cards, states: new Map(), reviews: [], settings: { ...tight, newIgnoreReviewLimit: true }, now: T0 }, '')!.front).toBe('a');
  });

  it('orders new cards by position, card type or at random', () => {
    const cards = parseCards('a ::: 1\nb ::: 2', 'D/n.md');
    const input = { cards, states: new Map(), reviews: [], now: T0 };
    expect(nextCard({ ...input, settings: S }, '')!.front).toBe('a');
    const byType = { ...S, newSort: 'card-type' as const };
    const order = (settings: ReviewSettings) => {
      const seen: string[] = [];
      for (let i = 0; i < 4; i++) seen.push(nextCard({ ...input, settings }, '', new Set(seen))!.id);
      return seen.map((id) => cards.find((c) => c.id === id)!.front);
    };
    expect(order(S)).toEqual(['a', '1', 'b', '2']);
    expect(order(byType)).toEqual(['a', 'b', '1', '2']);
    const random = order({ ...S, newSort: 'random' });
    expect([...random].sort()).toEqual(['1', '2', 'a', 'b']);
    // Repositioned cards come first.
    const states = replay([{ v: 1, id: 'A:1', t: T0, card: cards[3].id, k: 'reposition', pos: 0 }], S).states;
    expect(nextCard({ ...input, states, settings: S }, '')!.front).toBe('2');
  });

  it('marks a leech at the threshold, then every half threshold', () => {
    expect([7, 8, 9, 10, 11, 12].map((n) => isLeechLapse(n, 8))).toEqual([false, true, false, false, false, true]);
    expect(isLeechLapse(100, 0)).toBe(false);
  });
});

describe('custom study searches', () => {
  it('turns choices into sessions', () => {
    expect(customStudySearch({ kind: 'forgotten', deck: 'Lang', days: 2 })).toMatchObject({ search: 'deck:"Lang" rated:2:1', reschedule: false });
    expect(customStudySearch({ kind: 'tags', deck: '', tags: ['#verbs', 'nouns'], state: 'due' })!.search).toBe('(tag:verbs OR tag:nouns) is:due -is:suspended');
    expect(customStudySearch({ kind: 'more-new', deck: '', n: 5 })).toBeNull();
  });
});

describe('ReviewStore control', () => {
  let dir: string;
  let hive: Hive;
  let now: number;
  let store: ReviewStore;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'basalt-review2-'));
    cpSync(FIXTURE, dir, { recursive: true });
    writeFileSync(join(dir, 'Words.md'), '---\ndeck: Lang::French\ncreated: 2026-01-01\n---\n#cards\n\nchat ::: cat\nchien :: dog\n{{c1::Paris}} is in {{c2::France}}\n');
    writeFileSync(join(dir, 'Maths.md'), '#cards\n\n2 + 2 :: 4\n');
    hive = await Hive.open(dir);
    now = T0;
    store = new ReviewStore(hive, 'dev1', () => now);
    await store.load();
  });
  afterEach(async () => {
    store.close();
    await hive.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const byFront = (front: string) => store.cards().find((c) => c.front === front || c.front.includes(front))!;

  it('searches cards with card operators', async () => {
    const ids = (q: string) => store.search(q).map((c) => c.front.replace(/<[^>]+>/g, ''));
    expect(ids('deck:lang')).toHaveLength(5);
    expect(ids('deck:Lang::French card:reverse')).toEqual(['cat']);
    expect(ids('card:2 deck:lang')).toEqual(['cat', 'Paris is in […]']);
    expect(ids('is:new -deck:lang')).toEqual(['2 + 2']);
    await store.answer(byFront('chien').id, 1);
    expect(ids('is:learn')).toEqual(['chien']);
    expect(ids('rated:1:1')).toEqual(['chien']);
    expect(ids('rated:1:3')).toEqual([]);
    expect(ids('introduced:1')).toEqual(['chien']);
    expect(ids('prop:lapses=0 prop:reps>=1')).toEqual(['chien']);
    await store.flag(byFront('2 + 2').id, 3);
    expect(ids('flag:3')).toEqual(['2 + 2']);
    expect(ids('is:flagged')).toEqual(['2 + 2']);
    expect(ids('added:30 deck:lang')).toHaveLength(5);
    // Note search ignores card operators.
    expect(hive.search('deck:lang')).toEqual([]);
  });

  it('sets due dates, resets and repositions', async () => {
    const dog = byFront('chien');
    await store.setDue(dog.id, '3!');
    const id = store.cards().find((c) => c.front === 'chien')!.id;
    const info = store.cardInfo(id)!;
    expect(info.state).toBe('review');
    expect(info.interval).toBe(3);
    expect(store.search('prop:due=3').map((c) => c.id)).toEqual([id]);
    expect(store.search('is:due')).toEqual([]);
    now += 3 * DAY;
    expect(store.search('is:due').map((c) => c.id)).toEqual([id]);
    await store.forget(id, true);
    expect(store.cardInfo(id)!.state).toBe('new');
    expect(store.cardInfo(id)!.history.map((h) => ('manual' in h ? h.manual : h.r))).toEqual(['due', 'forget']);
    await expect(store.setDue(id, 'soon')).rejects.toThrow(/days from today/);
    // Reposition the maths card to the front.
    const maths = byFront('2 + 2');
    await store.reposition([maths.id], 0);
    expect(store.next('').card!.card.front).toBe('2 + 2');
  });

  it('buries siblings and handles leeches as the preset says', async () => {
    await hive.saveSettings({ review: { ...store.settings, buryNew: true, leechThreshold: 2, leechAction: 'suspend' } });
    const cat = byFront('chat');
    const stable = await store.answer(cat.id, 3);
    const reverse = store.cards().find((c) => c.id === `${stable}/r`)!;
    expect(store.cardInfo(reverse.id)!.buried).toBe(true);
    // Undo restores the sibling as well.
    await store.undo();
    expect(store.cardInfo(reverse.id)!.buried).toBe(false);

    const dog = byFront('chien');
    let id = await store.answer(dog.id, 3);
    now += 10 * 60000;
    await store.answer(id, 3); // graduates
    for (let lapse = 0; lapse < 2; lapse++) {
      now += 10 * DAY;
      id = await store.answer(id, 1); // lapse
      now += 10 * 60000;
      await store.answer(id, 3);
    }
    const info = store.cardInfo(id)!;
    expect(info.leech).toBe(true);
    expect(info.suspended).toBe(true);
    expect(readFileSync(join(dir, 'Words.md'), 'utf8')).toMatch(/tags:\s*\n\s*- leech|tags: \[leech\]/);
  });

  it('keeps finding a card by its old id after it gets a stable one', async () => {
    const two = byFront('2 + 2');
    expect(two.provisional).toBe(true);
    await store.flag(two.id, 1);
    expect(store.card(two.id)!.provisional).toBe(false);
    expect(store.cardInfo(two.id)!.flag).toBe(1);
    expect(store.study(two.id)!.flag).toBe(1);
    expect(await store.mark([two.id])).toBe(true);
    // Siblings from the same line are found by their old ids too.
    const cat = byFront('chat');
    const reverseOld = store.cards().find((c) => c.kind === 'reverse')!.id;
    await store.flag(cat.id, 2);
    expect(store.card(reverseOld)!.id).toMatch(/^c-[a-z0-9]+\/r$/);
  });

  it('marks notes and changes their deck', async () => {
    const two = byFront('2 + 2');
    expect(await store.mark([two.id])).toBe(true);
    expect(store.search('is:marked')).toHaveLength(1);
    expect(await store.mark([two.id])).toBe(false);
    expect(readFileSync(join(dir, 'Maths.md'), 'utf8')).not.toMatch(/marked/);
    expect(await store.changeDeck([two.id], 'Science/Maths')).toBe(1);
    expect(store.cards().find((c) => c.front === '2 + 2')!.deck).toBe('Science/Maths');
    expect(readFileSync(join(dir, 'Maths.md'), 'utf8')).toMatch(/^deck: Science::Maths$/m);
  });

  it('studies a session: rescheduling, or as a preview that logs nothing', async () => {
    await store.saveSession({ id: 's1', name: 'French', search: 'deck:Lang', limit: 2, order: 'added', reschedule: true });
    expect(store.rebuildSession('s1')).toBe(2);
    let step = store.sessionNext('s1');
    expect(step.counts.new).toBe(2);
    const first = await store.sessionAnswer('s1', step.card!.card.id, 4);
    step = store.sessionNext('s1');
    expect(step.card!.card.id).not.toBe(first);
    expect(store.reviews).toHaveLength(1);

    await store.saveSession({ id: 'p', name: 'Preview', search: 'is:new', limit: 10, order: 'random', reschedule: false, previewSecs: [60, 0, 0] });
    step = store.sessionNext('p');
    const card = step.card!.card.id;
    await store.sessionAnswer('p', card, 1);
    expect(store.reviews).toHaveLength(1); // nothing logged
    now += 61000;
    expect(store.sessionNext('p', now, []).card).not.toBeNull();
    expect(store.sessions().map((s) => s.id)).toEqual(['s1', 'p']);
    await store.deleteSession('s1');
    expect(store.sessions().map((s) => s.id)).toEqual(['p']);
  });

  it('raises today’s limits with custom study', async () => {
    await hive.saveSettings({ review: { ...store.settings, newPerDay: 1 } });
    const lang = () => store.decks().find((d) => d.path === 'Lang')!.new;
    expect(store.counts('').new).toBe(2); // one from Lang, one from Default
    await store.customStudy({ kind: 'more-new', deck: 'Lang', n: 3 });
    expect(lang()).toBe(4); // the extra applies to Lang and the decks under it
    await store.customStudy({ kind: 'more-new', deck: '', n: 1 });
    expect(lang()).toBe(5); // an extra for all decks applies to every deck
    now += DAY;
    expect(lang()).toBe(1);
  });

  it('adds cards to a note, tagging it when needed, and refuses lines that are not cards', async () => {
    await hive.write('Peru.md', '# Peru\n\nLima is the capital.\n');
    await expect(store.addCards('Peru.md', ['just words'])).rejects.toThrow(/Not a card/);
    await expect(store.addCards('Nope.md', ['a :: b'])).rejects.toThrow(/No note/);
    expect(await store.addCards('Peru.md', ['Capital of Peru? :: Lima', '{{c1::Lima}} is on the coast'])).toBe(2);
    const text = readFileSync(join(dir, 'Peru.md'), 'utf8');
    expect(text).toMatch(/^---\ntags: \[cards\]\n---\n# Peru/);
    expect(text).toMatch(/## Flashcards\n\nCapital of Peru\? :: Lima\n\{\{c1::Lima\}\} is on the coast\n$/);
    expect(store.cards().filter((c) => c.notePath === 'Peru.md')).toHaveLength(2);
  });

  it('computes stats from the log', async () => {
    let id = await store.answer(byFront('chien').id, 3, 5000);
    now += 10 * 60000;
    id = await store.answer(id, 1, 3000);
    const s = store.stats({ range: 'month' });
    expect(s.today).toMatchObject({ reviews: 2, again: 1, new: 1, learn: 1, timeMs: 8000 });
    expect(s.today.correct).toBe(0.5);
    expect(s.counts.new).toBe(5);
    expect(s.counts.learning).toBe(1);
    expect(s.days).toHaveLength(31);
    expect(s.days.at(-1)!.learn).toBe(2);
    expect(s.streak).toBe(1);
    expect(s.futureDue[0]).toBe(1);
    const empty = reviewStats({ cards: [], states: new Map(), reviews: [], now, dayStartHour: 4, presetOf: () => S, range: 'all' });
    expect(empty.today.correct).toBeNull();
  });
});
