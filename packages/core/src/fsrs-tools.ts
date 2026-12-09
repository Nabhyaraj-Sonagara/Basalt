// FSRS parameter optimizer and workload simulator. Isomorphic.
//
// Both use ts-fsrs (MIT) for the memory model, so the numbers they work with are exactly the ones
// the scheduler uses. The optimizer is our own: it fits the parameters to the review log by
// minimising log loss with Adam, on gradients from finite differences over batches of cards. The
// first-answer stabilities are fitted first, one at a time, from each card's second review.
// (open-spaced-repetition's own optimizer binding is MIT too, but ships native and WASI builds per
// platform, which would complicate packaging the desktop app.)
import { CLAMP_PARAMETERS, default_w, FSRSAlgorithm, W17_W18_Ceiling, type FSRSState } from 'ts-fsrs';
import { daysBetween, dayStart, type ReviewEntry, type ReviewRating } from './review';

/** One card's answers since it was last new: days since the previous answer, and the rating. */
export type ReviewSequence = { delta: number; r: ReviewRating }[];

/** Splits the log into per-card sequences. A card reset to new starts a new sequence. */
export function reviewSequences(reviews: ReviewEntry[], hour: number, opts: { from?: number; cards?: Set<string> } = {}): ReviewSequence[] {
  const byCard = new Map<string, ReviewEntry[][]>();
  for (const r of [...reviews].sort((a, b) => a.t - b.t)) {
    if (opts.cards && !opts.cards.has(r.card)) continue;
    let list = byCard.get(r.card);
    if (!list) byCard.set(r.card, (list = []));
    if (r.before === 'new' || !list.length) list.push([r]);
    else list.at(-1)!.push(r);
  }
  const out: ReviewSequence[] = [];
  for (const seqs of byCard.values()) {
    for (const seq of seqs) {
      // Only sequences seen from their first answer, and not before the cut-off.
      if (seq[0].before !== 'new' || (opts.from && seq[0].t < opts.from)) continue;
      out.push(seq.map((e, i) => ({ delta: i ? Math.max(0, daysBetween(seq[i - 1].t, e.t, hour)) : 0, r: e.r })));
    }
  }
  return out;
}

/** Reviews a day or more after the previous answer: the ones the model predicts. */
export const predictedReviews = (seqs: ReviewSequence[]): number => seqs.reduce((n, s) => n + s.filter((x, i) => i > 0 && x.delta >= 1).length, 0);

export interface FsrsMetrics {
  /** Mean log loss of the predicted recall (lower is better). */
  logLoss: number;
  /** Root mean square error between predicted and actual recall, by bins of prediction. */
  rmse: number;
  reviews: number;
}

const EPS = 1e-6;

function sequenceLoss(alg: FSRSAlgorithm, seq: ReviewSequence, sink?: (p: number, y: number) => void): { loss: number; n: number } {
  let state: FSRSState | null = null;
  let loss = 0;
  let n = 0;
  for (let i = 0; i < seq.length; i++) {
    const { delta, r } = seq[i];
    if (i > 0 && delta >= 1 && state) {
      const p = Math.min(1 - EPS, Math.max(EPS, alg.forgetting_curve(delta, state.stability)));
      const y = r > 1 ? 1 : 0;
      loss -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
      n++;
      sink?.(p, y);
    }
    state = alg.next_state(state, i ? delta : 0, r);
  }
  return { loss, n };
}

const algorithm = (w: number[]) => new FSRSAlgorithm({ w, enable_short_term: true });

/** How well parameters predict the log. */
export function evaluateFsrs(seqs: ReviewSequence[], weights: readonly number[] = default_w): FsrsMetrics {
  const alg = algorithm([...weights]);
  const bins = Array.from({ length: 20 }, () => ({ p: 0, y: 0, n: 0 }));
  let loss = 0;
  let n = 0;
  for (const s of seqs) {
    const r = sequenceLoss(alg, s, (p, y) => {
      const b = bins[Math.min(19, Math.floor(p * 20))];
      b.p += p;
      b.y += y;
      b.n++;
    });
    loss += r.loss;
    n += r.n;
  }
  let se = 0;
  for (const b of bins) if (b.n) se += b.n * (b.p / b.n - b.y / b.n) ** 2;
  return { logLoss: n ? loss / n : 0, rmse: n ? Math.sqrt(se / n) : 0, reviews: n };
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fits a first-answer stability to the second reviews after that answer (golden-section search). */
function fitInitialStability(pairs: { delta: number; y: number }[], decayW: number[], fallback: number): number {
  if (pairs.length < 8) return fallback;
  const alg = algorithm(decayW);
  const loss = (s: number) => {
    let l = 0;
    for (const { delta, y } of pairs) {
      const p = Math.min(1 - EPS, Math.max(EPS, alg.forgetting_curve(delta, s)));
      l -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
    }
    // A gentle pull towards the default keeps sparse ratings sensible.
    return l / pairs.length + 0.02 * Math.log(s / fallback) ** 2;
  };
  let lo = Math.log(0.01);
  let hi = Math.log(100);
  const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 60; i++) {
    const a = hi - g * (hi - lo);
    const b = lo + g * (hi - lo);
    if (loss(Math.exp(a)) < loss(Math.exp(b))) hi = b;
    else lo = a;
  }
  return Math.exp((lo + hi) / 2);
}

export interface OptimizeOptions {
  /** Parameters in use now; the result is only kept when it predicts the log better. */
  current?: readonly number[];
  iterations?: number;
  /** Sequences per batch. */
  batch?: number;
  seed?: number;
  /** Called between iterations so a long run can yield to the event loop and report progress. */
  tick?: (done: number) => Promise<void> | void;
}

export interface OptimizeResult {
  weights: number[];
  before: FsrsMetrics;
  after: FsrsMetrics;
  /** False when the current parameters were already as good. */
  changed: boolean;
}

/** Fewest predicted reviews the optimizer will work from. */
export const MIN_OPTIMIZE_REVIEWS = 50;

export async function optimizeFsrs(seqs: ReviewSequence[], opts: OptimizeOptions = {}): Promise<OptimizeResult> {
  const total = predictedReviews(seqs);
  if (total < MIN_OPTIMIZE_REVIEWS) {
    throw new Error(`Optimizing needs at least ${MIN_OPTIMIZE_REVIEWS} reviews a day or more apart; this has ${total}.`);
  }
  const current = opts.current?.length === default_w.length ? [...opts.current] : [...default_w];
  const bounds = CLAMP_PARAMETERS(W17_W18_Ceiling, true);
  const clampW = (w: number[]) => w.map((v, i) => Math.min(bounds[i][1], Math.max(bounds[i][0], v)));

  // 1. First-answer stabilities, from each card's first review a day or more later.
  const w = [...default_w];
  for (let g = 1; g <= 4; g++) {
    const pairs = seqs.filter((s) => s.length > 1 && s[0].r === g && s[1].delta >= 1).map((s) => ({ delta: s[1].delta, y: s[1].r > 1 ? 1 : 0 }));
    w[g - 1] = fitInitialStability(pairs, w, default_w[g - 1]);
  }
  // Stabilities should rise with the rating.
  for (let g = 1; g < 4; g++) w[g] = Math.max(w[g], w[g - 1]);

  // 2. The rest with Adam, in a space where every parameter runs 0–1 between its bounds.
  const free = Array.from({ length: w.length - 4 }, (_, i) => i + 4);
  const span = bounds.map(([lo, hi]) => hi - lo);
  const toX = (v: number, i: number) => (v - bounds[i][0]) / span[i];
  const toW = (x: number, i: number) => bounds[i][0] + x * span[i];
  const x = w.map(toX);
  const m = new Array(w.length).fill(0);
  const v = new Array(w.length).fill(0);
  const lr = 0.02;
  const iterations = opts.iterations ?? 120;
  const batchSize = Math.min(seqs.length, opts.batch ?? 512);
  const random = rng(opts.seed ?? 1);
  const reg = 0.5 * Math.min(1, 1000 / total);
  const prior = default_w.map(toX);
  const objective = (xs: number[], batch: ReviewSequence[]) => {
    const alg = algorithm(clampW(xs.map(toW)));
    let loss = 0;
    let n = 0;
    for (const s of batch) {
      const r = sequenceLoss(alg, s);
      loss += r.loss;
      n += r.n;
    }
    let pen = 0;
    for (const i of free) pen += (xs[i] - prior[i]) ** 2;
    return (n ? loss / n : 0) + reg * pen;
  };
  const h = 1e-3;
  for (let it = 0; it < iterations; it++) {
    const batch: ReviewSequence[] = [];
    if (batchSize >= seqs.length) batch.push(...seqs);
    else for (let i = 0; i < batchSize; i++) batch.push(seqs[Math.floor(random() * seqs.length)]);
    const step = lr * (1 - 0.7 * (it / iterations));
    for (const i of free) {
      const up = [...x];
      const down = [...x];
      up[i] = Math.min(1, x[i] + h);
      down[i] = Math.max(0, x[i] - h);
      const grad = (objective(up, batch) - objective(down, batch)) / (up[i] - down[i] || h);
      m[i] = 0.9 * m[i] + 0.1 * grad;
      v[i] = 0.999 * v[i] + 0.001 * grad * grad;
      const mh = m[i] / (1 - 0.9 ** (it + 1));
      const vh = v[i] / (1 - 0.999 ** (it + 1));
      x[i] = Math.min(1, Math.max(0, x[i] - (step * mh) / (Math.sqrt(vh) + 1e-8)));
    }
    await opts.tick?.((it + 1) / iterations);
  }
  const fitted = clampW(x.map(toW)).map((n) => Math.round(n * 10000) / 10000);
  const before = evaluateFsrs(seqs, current);
  const after = evaluateFsrs(seqs, fitted);
  const changed = after.logLoss < before.logLoss - 1e-5;
  return { weights: changed ? fitted : current, before, after: changed ? after : before, changed };
}

// ---------- simulator ----------

export interface SimulateInput {
  weights?: readonly number[];
  retention: number;
  maxInterval: number;
  /** Days to simulate. */
  days: number;
  newPerDay: number;
  reviewsPerDay: number;
  /** New cards waiting to be studied (Infinity for an endless supply). */
  newCards: number;
  /** Cards already studied: stability, difficulty, last review and due time (epoch ms). */
  existing: { s: number; d: number; last: number; due: number }[];
  now: number;
  dayStartHour: number;
  /** Chances of Again, Hard, Good, Easy on a card's first answer. */
  firstRatings?: [number, number, number, number];
  /** Chances of Hard, Good, Easy when a review is remembered. */
  recallRatings?: [number, number, number];
  /** Seconds a review, a new card and a lapse take. */
  secs?: { review: number; new: number; lapse: number };
  seed?: number;
}

export interface SimDay {
  /** Days from today. */
  day: number;
  reviews: number;
  news: number;
  lapses: number;
  minutes: number;
  /** Expected number of cards you would remember at the end of the day. */
  memorized: number;
}

export interface SimResult {
  days: SimDay[];
  totalReviews: number;
  totalMinutes: number;
  memorized: number;
}

function pick<T extends number[]>(p: T, x: number): number {
  let acc = 0;
  const sum = p.reduce((a, b) => a + b, 0) || 1;
  for (let i = 0; i < p.length; i++) {
    acc += p[i] / sum;
    if (x < acc) return i;
  }
  return p.length - 1;
}

/** Simulates the coming days of study under a preset, from the cards you have. */
export function simulateFsrs(input: SimulateInput): SimResult {
  const w = input.weights?.length === default_w.length ? [...input.weights] : [...default_w];
  const alg = new FSRSAlgorithm({
    w,
    request_retention: Math.min(0.99, Math.max(0.7, input.retention)),
    maximum_interval: Math.max(1, input.maxInterval),
    enable_short_term: true,
  });
  const random = rng(input.seed ?? 7);
  const first = input.firstRatings ?? [0.15, 0.1, 0.65, 0.1];
  const recall = input.recallRatings ?? [0.1, 0.8, 0.1];
  const secs = input.secs ?? { review: 8, new: 20, lapse: 25 };
  const today = dayStart(input.now, input.dayStartHour);
  const dayOf = (t: number) => Math.round((dayStart(t, input.dayStartHour) - today) / 86400000);
  // Cards as parallel arrays: stability, difficulty, last review day, due day.
  const S: number[] = [];
  const D: number[] = [];
  const last: number[] = [];
  const due: number[] = [];
  for (const c of input.existing) {
    S.push(c.s);
    D.push(c.d);
    last.push(dayOf(c.last));
    due.push(Math.max(0, dayOf(c.due)));
  }
  let waiting = input.newCards;
  const interval = (s: number) => Math.min(input.maxInterval, Math.max(1, alg.next_interval(s, 0)));
  const out: SimDay[] = [];
  for (let day = 0; day < input.days; day++) {
    const todo: number[] = [];
    for (let i = 0; i < due.length; i++) if (due[i] <= day) todo.push(i);
    todo.sort((a, b) => due[a] - due[b]);
    let reviews = 0;
    let lapses = 0;
    let seconds = 0;
    for (const i of todo.slice(0, input.reviewsPerDay)) {
      const elapsed = day - last[i];
      const r = alg.forgetting_curve(elapsed, S[i]);
      const ok = random() < r;
      let state: FSRSState = alg.next_state({ stability: S[i], difficulty: D[i] }, elapsed, ok ? 2 + pick(recall, random()) : 1);
      if (!ok) {
        // Relearnt the same day.
        state = alg.next_state(state, 0, 3);
        lapses++;
        seconds += secs.lapse;
      } else seconds += secs.review;
      S[i] = state.stability;
      D[i] = state.difficulty;
      last[i] = day;
      due[i] = day + interval(state.stability);
      reviews++;
    }
    let news = 0;
    const room = Math.max(0, input.reviewsPerDay - reviews);
    const fresh = Math.min(input.newPerDay, waiting, room);
    for (let k = 0; k < fresh; k++) {
      const g = 1 + pick(first, random());
      let state = alg.next_state(null, 0, g);
      if (g < 3) state = alg.next_state(state, 0, 3);
      S.push(state.stability);
      D.push(state.difficulty);
      last.push(day);
      due.push(day + interval(state.stability));
      news++;
      seconds += secs.new;
    }
    waiting -= news;
    let memorized = 0;
    for (let i = 0; i < S.length; i++) memorized += alg.forgetting_curve(Math.max(0, day + 1 - last[i]), S[i]);
    out.push({ day, reviews, news, lapses, minutes: Math.round(seconds / 6) / 10, memorized: Math.round(memorized) });
  }
  return {
    days: out,
    totalReviews: out.reduce((n, d) => n + d.reviews + d.news, 0),
    totalMinutes: Math.round(out.reduce((n, d) => n + d.minutes, 0)),
    memorized: out.at(-1)?.memorized ?? 0,
  };
}

/** Rating chances and answer times from the log, for the simulator. */
export function simulatorHabits(reviews: ReviewEntry[]): Pick<SimulateInput, 'firstRatings' | 'recallRatings' | 'secs'> {
  const firstCounts: [number, number, number, number] = [1, 1, 1, 1];
  const recallCounts: [number, number, number] = [1, 1, 1];
  const t = { review: [] as number[], new: [] as number[], lapse: [] as number[] };
  for (const r of reviews) {
    if (r.before === 'new') {
      firstCounts[r.r - 1]++;
      if (r.ms) t.new.push(r.ms);
    } else if (r.before === 'review') {
      if (r.r > 1) recallCounts[r.r - 2]++;
      if (r.ms) (r.r === 1 ? t.lapse : t.review).push(r.ms);
    }
  }
  const mean = (xs: number[], d: number) => (xs.length >= 5 ? xs.reduce((a, b) => a + b, 0) / xs.length / 1000 : d);
  return {
    firstRatings: firstCounts,
    recallRatings: recallCounts,
    secs: { review: mean(t.review, 8), new: mean(t.new, 20), lapse: mean(t.lapse, 25) },
  };
}
