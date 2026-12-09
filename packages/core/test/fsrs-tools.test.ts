import { describe, expect, it } from 'vitest';
import { default_w, FSRSAlgorithm } from 'ts-fsrs';
import { evaluateFsrs, optimizeFsrs, reviewSequences, simulateFsrs, simulatorHabits, type ReviewSequence } from '../src/fsrs-tools';
import type { ReviewEntry, ReviewRating } from '../src/review';

/** Review histories drawn from a memory that forgets faster than the default parameters say. */
function synthetic(n: number, seed = 3): ReviewSequence[] {
  const w = [...default_w];
  w[0] = 0.1; w[1] = 0.4; w[2] = 1.2; w[3] = 4;
  w[8] = 1.0;
  const alg = new FSRSAlgorithm({ w, request_retention: 0.9, enable_short_term: true });
  let a = seed;
  const rand = () => ((a = (a * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: ReviewSequence[] = [];
  for (let c = 0; c < n; c++) {
    const g = (1 + Math.floor(rand() * 4)) as ReviewRating;
    let st = alg.next_state(null, 0, g);
    const seq: ReviewSequence = [{ delta: 0, r: g }];
    for (let k = 0; k < 6; k++) {
      const delta = Math.max(1, Math.round(alg.next_interval(st.stability, 0) * (0.5 + rand())));
      const ok = rand() < alg.forgetting_curve(delta, st.stability);
      const r = (ok ? 3 : 1) as ReviewRating;
      seq.push({ delta, r });
      st = alg.next_state(st, delta, r);
    }
    out.push(seq);
  }
  return out;
}

describe('FSRS optimizer', () => {
  it('splits the log into sequences per card, restarting after a reset', () => {
    const e = (card: string, t: number, r: ReviewRating, before: ReviewEntry['before']): ReviewEntry => ({ card, t, r, before, ivl: 1, s: 1, d: 5 });
    const DAY = 86400000;
    const t0 = new Date(2026, 0, 5, 9).getTime();
    const seqs = reviewSequences([e('a', t0, 3, 'new'), e('a', t0 + 3 * DAY, 3, 'review'), e('a', t0 + 9 * DAY, 3, 'new'), e('b', t0, 1, 'new')], 4);
    expect(seqs).toEqual([[{ delta: 0, r: 3 }, { delta: 3, r: 3 }], [{ delta: 0, r: 3 }], [{ delta: 0, r: 1 }]]);
    expect(reviewSequences([e('a', t0, 3, 'new')], 4, { from: t0 + 1 })).toEqual([]);
  });

  it('fits parameters that predict the log better than the defaults', async () => {
    const seqs = synthetic(400);
    const before = evaluateFsrs(seqs);
    const res = await optimizeFsrs(seqs, { iterations: 40, batch: 200 });
    expect(res.changed).toBe(true);
    expect(res.weights).toHaveLength(default_w.length);
    expect(res.after.logLoss).toBeLessThan(before.logLoss);
    // The fitted first-answer stability for Again is near the true 0.1, not the default.
    expect(res.weights[0]).toBeLessThan(1);
  }, 30000);

  it('refuses to work from too few reviews', async () => {
    await expect(optimizeFsrs(synthetic(3))).rejects.toThrow(/at least/);
  });
});

describe('simulator', () => {
  const base = { retention: 0.9, maxInterval: 36500, days: 60, newPerDay: 10, reviewsPerDay: 9999, newCards: Infinity, existing: [], now: new Date(2026, 0, 5, 9).getTime(), dayStartHour: 4 };

  it('is repeatable and adds new cards each day', () => {
    const a = simulateFsrs(base);
    expect(simulateFsrs(base)).toEqual(a);
    expect(a.days).toHaveLength(60);
    expect(a.days[0].news).toBe(10);
    expect(a.days.at(-1)!.memorized).toBeGreaterThan(400);
  });

  it('asks for more reviews at a higher desired retention', () => {
    const lo = simulateFsrs({ ...base, retention: 0.8 });
    const hi = simulateFsrs({ ...base, retention: 0.97 });
    expect(hi.totalReviews).toBeGreaterThan(lo.totalReviews);
  });

  it('stops adding new cards when they run out, and respects the review limit', () => {
    const r = simulateFsrs({ ...base, newCards: 25, reviewsPerDay: 12 });
    expect(r.days.reduce((n, d) => n + d.news, 0)).toBe(25);
    for (const d of r.days) expect(d.reviews + d.news).toBeLessThanOrEqual(12);
  });

  it('learns rating habits and answer times from the log', () => {
    const e = (r: ReviewRating, before: ReviewEntry['before'], ms: number): ReviewEntry => ({ card: 'x', t: 0, r, before, ivl: 1, s: 1, d: 5, ms });
    const h = simulatorHabits([...Array(6)].map(() => e(3, 'review', 4000)));
    expect(h.secs!.review).toBe(4);
    expect(h.recallRatings![1]).toBe(7);
  });
});
