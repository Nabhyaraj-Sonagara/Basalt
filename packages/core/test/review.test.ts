import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hive } from '../src/hive';
import { ReviewStore } from '../src/review-store';
import { DEFAULT_REVIEW_SETTINGS, dayStart, deckTree, formatInterval, nextCard, replay, type ReviewEvent } from '../src/review';
import { parseCards } from '../src/cards';

const S = DEFAULT_REVIEW_SETTINGS;
const DAY = 86400000;
const T0 = new Date(2026, 0, 5, 9, 0, 0).getTime();

const ev = (id: string, t: number, card: string, r: 1 | 2 | 3 | 4): ReviewEvent => ({ v: 1, id, t, card, k: 'review', r });

describe('replay', () => {
  it('is deterministic and independent of the order logs arrive in', () => {
    const a = [ev('A:1', T0, 'x', 3), ev('A:2', T0 + 10 * 60000, 'x', 3), ev('A:3', T0 + 3 * DAY, 'x', 3)];
    const b = [ev('B:1', T0 + 1000, 'y', 1), ev('B:2', T0 + 2 * DAY, 'x', 4)];
    const one = replay([...a, ...b], S).states;
    const two = replay([...b.reverse(), ...a.reverse()], S).states;
    expect(one.get('x')!.fsrs).toEqual(two.get('x')!.fsrs);
    expect(one.get('y')!.fsrs).toEqual(two.get('y')!.fsrs);
    expect(one.get('x')!.fsrs.reps).toBe(4);
  });

  it('drops undone events', () => {
    const events: ReviewEvent[] = [ev('A:1', T0, 'x', 3), ev('A:2', T0 + 1000, 'x', 1), { v: 1, id: 'A:3', t: T0 + 2000, card: 'x', k: 'undo', of: 'A:2' }];
    const { states, reviews } = replay(events, S);
    expect(states.get('x')!.lastRating).toBe(3);
    expect(reviews).toHaveLength(1);
  });

  it('moves a learning card through its steps and graduates it', () => {
    const { states } = replay([ev('A:1', T0, 'x', 3), ev('A:2', T0 + 10 * 60000, 'x', 3)], S);
    const card = states.get('x')!.fsrs;
    expect(card.state).toBe(2); // Review
    expect(card.due.getTime() - (T0 + 10 * 60000)).toBeGreaterThanOrEqual(DAY - 60000);
  });
});

describe('queue', () => {
  const cards = parseCards(['a :: 1', 'b :: 2', 'c :: 3'].join('\n'), 'Deck/n.md');
  const [a, b, c] = cards;

  it('shows learning cards first, then reviews, then new cards within the limit', () => {
    const events = [ev('A:1', T0 - DAY * 3, b.id, 3), ev('A:2', T0 - DAY * 3 + 600000, b.id, 3), ev('A:3', T0 - 60000, c.id, 1)];
    const { states, reviews } = replay(events, S);
    const input = { cards, states, reviews, settings: S, now: T0 + 2 * DAY };
    // c is a learning card due now; b is due for review; a is new.
    expect(nextCard({ ...input, now: T0 }, '')!.id).toBe(c.id);
    // Two days later c is still learning (overdue), so it still comes first, then b.
    expect(nextCard(input, '')!.id).toBe(c.id);
    expect(nextCard(input, '', new Set([c.id]))!.id).toBe(b.id);
    expect(nextCard(input, '', new Set([b.id, c.id]))!.id).toBe(a.id);
    expect(nextCard({ ...input, settings: { ...S, newPerDay: 0 } }, '', new Set([b.id, c.id]))).toBeNull();
  });

  it('counts new cards introduced today against the limit, and resets at the day start', () => {
    const events = [ev('A:1', T0, a.id, 3)];
    const { states, reviews } = replay(events, S);
    const tree = deckTree({ cards, states, reviews, settings: { ...S, newPerDay: 2 }, now: T0 + 1000 });
    expect(tree[0]).toMatchObject({ path: 'Deck', new: 1, learn: 1, total: 3 });
    const tomorrow = deckTree({ cards, states, reviews, settings: { ...S, newPerDay: 2 }, now: T0 + DAY });
    expect(tomorrow[0].new).toBe(2);
  });

  it('puts the day boundary at the configured hour', () => {
    const at3am = new Date(2026, 0, 6, 3, 0).getTime();
    expect(dayStart(at3am, 4)).toBe(new Date(2026, 0, 5, 4, 0).getTime());
    expect(formatInterval(10 * 60000)).toBe('10m');
    expect(formatInterval(3 * DAY)).toBe('3d');
  });
});

const FIXTURE = resolve(__dirname, '../../../fixtures/sample-hive');

describe('ReviewStore', () => {
  let dir: string;
  let hive: Hive;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'basalt-review-'));
    cpSync(FIXTURE, dir, { recursive: true });
    writeFileSync(join(dir, 'Flashcards.md'), '#cards\n\nFrance :: Paris\nSpain ::: Madrid\n');
    writeFileSync(join(dir, 'Not cards.md'), 'Italy :: Rome\n');
    hive = await Hive.open(dir);
  });
  afterEach(async () => {
    await hive.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds cards only in opt-in notes', async () => {
    const store = new ReviewStore(hive, 'dev1', () => T0);
    await store.load();
    expect(store.cards().map((c) => c.front)).toEqual(['France', 'Spain', 'Madrid']);
    await hive.saveSettings({ review: { ...S, scope: 'all' } });
    store.reparseAll();
    expect(store.cards().map((c) => c.front)).toContain('Italy');
  });

  it('writes the block id at the first review and logs to its own file', async () => {
    let now = T0;
    const store = new ReviewStore(hive, 'dev1', () => now);
    await store.load();
    const before = readFileSync(join(dir, 'Flashcards.md'), 'utf8');
    const step = store.next('');
    expect(step.card!.card.front).toBe('France');
    expect(step.counts).toEqual({ new: 3, learn: 0, due: 0 });
    const id = await store.answer(step.card!.card.id, 3, 4200);
    const after = readFileSync(join(dir, 'Flashcards.md'), 'utf8');
    expect(after).not.toBe(before);
    expect(after).toMatch(new RegExp(`^France :: Paris \\^${id}$`, 'm'));
    const files = readdirSync(join(dir, '.basalt/review/log/dev1'));
    expect(files).toEqual(['2026-01.jsonl']);
    const logged = JSON.parse(readFileSync(join(dir, '.basalt/review/log/dev1', files[0]), 'utf8').trim());
    expect(logged).toMatchObject({ v: 1, k: 'review', card: id, r: 3, ms: 4200 });
    // The card is now learning; the next new card comes up.
    now += 1000;
    expect(store.next('').card!.card.front).toBe('Spain');
    expect(store.counts('')).toEqual({ new: 2, learn: 1, due: 0 });
    // Undo restores it.
    expect(await store.undo()).toBe(id);
    expect(store.counts('')).toEqual({ new: 3, learn: 0, due: 0 });
  });

  it('merges another device’s log on reload without conflicts', async () => {
    const one = new ReviewStore(hive, 'dev1', () => T0);
    await one.load();
    const france = await one.answer(one.next('').card!.card.id, 3);
    // Another device reviewed Spain: its log file arrives by sync.
    const spain = one.cards().find((c) => c.front === 'Spain')!;
    const other = join(dir, '.basalt/review/log/dev2');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, '2026-01.jsonl'), `${JSON.stringify(ev('dev2:1', T0 + 500, spain.id, 4))}\n{"broken\n`);
    await one.reloadLogs();
    expect(one.states.get(france)!.fsrs.reps).toBe(1);
    expect(one.states.get(spain.id)!.fsrs.reps).toBe(1);
    expect(existsSync(join(dir, 'Flashcards (conflict'))).toBe(false);
  });

  it('buries and suspends cards', async () => {
    let now = T0;
    const store = new ReviewStore(hive, 'dev1', () => now);
    await store.load();
    const first = store.next('').card!.card.id;
    await store.bury(first);
    expect(store.next('').card!.card.front).toBe('Spain');
    expect(store.counts('').new).toBe(2);
    now += 1 * DAY;
    expect(store.counts('').new).toBe(3);
    const stable = store.cards().find((c) => c.front === 'France')!.id;
    await store.suspend(stable);
    expect(store.counts('').new).toBe(2);
  });
});
