import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRESET,
  DEFAULT_REVIEW_SETTINGS,
  balanceInterval,
  dayNumber,
  newCardState,
  previewAnswers,
  replay,
  sm2Next,
  type DayLoad,
  type ReviewEvent,
  type ReviewPreset,
} from '../src/review';

const DAY = 86400000;
const T0 = new Date(2026, 0, 5, 9, 0, 0).getTime();
const ev = (id: string, t: number, card: string, r: 1 | 2 | 3 | 4, extra: Partial<ReviewEvent> = {}): ReviewEvent =>
  ({ v: 1, id, t, card, k: 'review', r, ...extra }) as ReviewEvent;

const SM2: ReviewPreset = { ...DEFAULT_PRESET, algorithm: 'sm2', loadBalance: false };

describe('SM-2', () => {
  it('walks the learning steps, graduates, and grows by the ease', () => {
    let s = newCardState(T0);
    let r = sm2Next(SM2, s, T0, 3, 4);
    expect(r.review).toBe(false);
    expect(r.card.due.getTime() - T0).toBe(10 * 60000);
    s = { ...s, fsrs: { ...r.card, last_review: new Date(T0), reps: 1 } };
    r = sm2Next(SM2, s, T0 + 10 * 60000, 3, 4);
    expect(r.review).toBe(true);
    expect(r.card.scheduled_days).toBe(1);
    s = { ...s, fsrs: { ...r.card, last_review: new Date(T0 + 10 * 60000) }, ease: r.ease };
    // On time: 1 day × 2.5 → 3 days (at least one more than Hard).
    r = sm2Next(SM2, s, T0 + DAY, 3, 4);
    expect(r.card.scheduled_days).toBe(3);
    expect(r.ease).toBe(2.5);
  });

  it('lowers the ease on Again and relearns back to the minimum interval', () => {
    const s = newCardState(T0);
    s.fsrs = { ...s.fsrs, state: 2, scheduled_days: 20, last_review: new Date(T0 - 20 * DAY), reps: 5 };
    s.ease = 2.5;
    const r = sm2Next(SM2, s, T0, 1, 4);
    expect(r.ease).toBeCloseTo(2.3);
    expect(r.card.state).toBe(3); // Relearning
    expect(r.card.lapses).toBe(1);
    const back = sm2Next(SM2, { ...s, fsrs: r.card, ease: r.ease }, T0 + 10 * 60000, 3, 4);
    expect(back.review).toBe(true);
    expect(back.card.scheduled_days).toBe(1);
  });

  it('never lets the ease fall below 130%', () => {
    const s = newCardState(T0);
    s.fsrs = { ...s.fsrs, state: 2, scheduled_days: 4, last_review: new Date(T0 - 4 * DAY) };
    s.ease = 1.35;
    expect(sm2Next(SM2, s, T0, 2, 4).ease).toBe(1.3);
  });

  it('replays under SM-2 when the preset says so, keeping FSRS memory state', () => {
    const settings = { ...DEFAULT_REVIEW_SETTINGS, algorithm: 'sm2' as const };
    const { states } = replay([ev('A:1', T0, 'x', 3), ev('A:2', T0 + 600000, 'x', 3), ev('A:3', T0 + DAY, 'x', 4)], settings);
    const x = states.get('x')!;
    expect(x.ease).toBeCloseTo(2.65);
    expect(x.fsrs.stability).toBeGreaterThan(0);
    expect(x.fsrs.reps).toBe(3);
  });
});

describe('load balancer and easy days', () => {
  const p = { maxInterval: 36500, loadBalance: true, easyDays: [1, 1, 1, 1, 1, 1, 1] };

  it('picks the least loaded day within the fuzz range', () => {
    const load: DayLoad = new Map();
    for (let d = 80; d <= 120; d++) load.set(dayNumber(T0 + d * DAY, 4), 50);
    load.set(dayNumber(T0 + 97 * DAY, 4), 2);
    expect(balanceInterval(100, 100, T0, p, 4, load, 'card')).toBe(97);
  });

  it('keeps reviews off days marked as easy', () => {
    // Only Sundays are normal days.
    const days = balanceInterval(100, 100, T0, { ...p, loadBalance: false, easyDays: [1, 0, 0, 0, 0, 0, 0] }, 4, undefined, 'card');
    expect(new Date(T0 + days * DAY).getDay()).toBe(0);
    expect(Math.abs(days - 100)).toBeLessThanOrEqual(7);
  });

  it('leaves short intervals alone', () => {
    expect(balanceInterval(2, 2, T0, p, 4, new Map(), 'card')).toBe(2);
  });

  it('spreads cards answered together across equally loaded days', () => {
    const picks = new Set(Array.from({ length: 30 }, (_, i) => balanceInterval(60, 60, T0, p, 4, new Map(), `c${i}`)));
    expect(picks.size).toBeGreaterThan(2);
  });

  it('replays deterministically with balancing, whatever order the logs arrive in', () => {
    const events: ReviewEvent[] = [];
    for (let i = 0; i < 20; i++) {
      events.push(ev(`A:${i}:1`, T0 + i, `c${i}`, 3), ev(`A:${i}:2`, T0 + 600000 + i, `c${i}`, 3), ev(`A:${i}:3`, T0 + 2 * DAY + i, `c${i}`, 3));
    }
    const one = replay(events, DEFAULT_REVIEW_SETTINGS);
    const two = replay([...events].reverse(), DEFAULT_REVIEW_SETTINGS);
    for (let i = 0; i < 20; i++) expect(one.states.get(`c${i}`)!.fsrs.due).toEqual(two.states.get(`c${i}`)!.fsrs.due);
    expect([...one.load.values()].reduce((a, b) => a + b, 0)).toBe(20);
  });

  it('shows on the buttons what an answer will do', () => {
    const { states, load } = replay([ev('A:1', T0, 'x', 3), ev('A:2', T0 + 600000, 'x', 3)], DEFAULT_REVIEW_SETTINGS);
    const now = T0 + 5 * DAY;
    const next = previewAnswers(states.get('x'), now, DEFAULT_PRESET, { id: 'x', hour: 4, load });
    const after = replay([ev('A:1', T0, 'x', 3), ev('A:2', T0 + 600000, 'x', 3), ev('A:3', now, 'x', 3)], DEFAULT_REVIEW_SETTINGS);
    expect(after.states.get('x')!.fsrs.due.getTime()).toBe(next[3]);
  });
});

describe('rescheduled answers', () => {
  it('uses the due time logged with the answer', () => {
    const due = T0 + 600000 + 9 * DAY;
    const { states } = replay([ev('A:1', T0, 'x', 3), ev('A:2', T0 + 600000, 'x', 3, { due } as Partial<ReviewEvent>)], DEFAULT_REVIEW_SETTINGS);
    const x = states.get('x')!.fsrs;
    expect(x.due.getTime()).toBe(due);
    expect(x.scheduled_days).toBe(9);
  });
});
