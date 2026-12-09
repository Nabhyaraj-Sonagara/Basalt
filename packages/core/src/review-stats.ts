// Flashcard statistics, computed from replayed card states and the review log. Isomorphic.
import { State } from 'ts-fsrs';
import type { CardRecord } from './cards';
import { addDays, dayStart, nextDayStart, retrievability, type CardState, type ReviewEntry, type ReviewPreset } from './review';

/** Cards with an interval of this many days or more are mature. */
export const MATURE_DAYS = 21;

export type StatsRange = 'month' | 'quarter' | 'year' | 'all';
export const RANGE_DAYS: Record<StatsRange, number | null> = { month: 31, quarter: 92, year: 365, all: null };

export interface Bucket {
  /** Lower bound, inclusive. */
  from: number;
  /** Upper bound, exclusive (Infinity for the last). */
  to: number;
  count: number;
}

export interface DayReviews {
  /** Start of the study day (epoch ms). */
  day: number;
  learn: number;
  young: number;
  mature: number;
  relearn: number;
  timeMs: number;
}

export interface ReviewStats {
  today: {
    reviews: number;
    again: number;
    /** Share of answers that were not Again, or null with no answers. */
    correct: number | null;
    timeMs: number;
    learn: number;
    review: number;
    relearn: number;
    new: number;
  };
  /** Reviews due on each of the next days (index 0 = today, overdue included). */
  futureDue: number[];
  overdue: number;
  /** Every study day in the range, oldest first. */
  days: DayReviews[];
  /** Days studied in a row, ending today or yesterday. */
  streak: number;
  /** Share of days in the range with reviews. */
  daysStudied: number;
  counts: { new: number; learning: number; relearning: number; young: number; mature: number; suspended: number; buried: number };
  intervals: Bucket[];
  stability: Bucket[];
  difficulty: Bucket[];
  retrievability: Bucket[];
  /** Pass rate of review answers in the range, split by young and mature. */
  retention: { young: { pass: number; total: number }; mature: { pass: number; total: number } };
  /** Answers per button in the range, split by the card's state before the answer. */
  buttons: { learn: number[]; young: number[]; mature: number[] };
  /** Answers in the range by hour of the day (0–23), and how many weren't Again. */
  hours: { total: number; pass: number }[];
  /** Pass rate of review answers over fixed periods, whatever the range. */
  trueRetention: { label: string; young: { pass: number; total: number }; mature: { pass: number; total: number } }[];
}

const DAY_EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 30, 60, 90, 180, 365, 730, Infinity];

function histogram(values: number[], edges: number[]): Bucket[] {
  const out = edges.slice(0, -1).map((from, i) => ({ from, to: edges[i + 1], count: 0 }));
  for (const v of values) {
    const b = out.find((x) => v >= x.from && v < x.to) ?? out[out.length - 1];
    if (b) b.count++;
  }
  return out;
}

export interface StatsInput {
  cards: CardRecord[];
  states: Map<string, CardState>;
  reviews: ReviewEntry[];
  now: number;
  dayStartHour: number;
  presetOf: (card: CardRecord) => ReviewPreset;
  range: StatsRange;
}

export function reviewStats(input: StatsInput): ReviewStats {
  const { cards, states, now, dayStartHour: hour } = input;
  const ids = new Set(cards.map((c) => c.id));
  const today = dayStart(now, hour);
  const tomorrow = nextDayStart(now, hour);
  const rangeDays = RANGE_DAYS[input.range];

  // Interval before each answer, to tell young reviews from mature ones.
  const lastIvl = new Map<string, number>();
  const reviews: (ReviewEntry & { prevIvl: number })[] = [];
  for (const r of input.reviews) {
    if (!ids.has(r.card)) continue;
    reviews.push({ ...r, prevIvl: lastIvl.get(r.card) ?? 0 });
    lastIvl.set(r.card, r.ivl);
  }
  const first = reviews.length ? dayStart(reviews[0].t, hour) : today;
  const start = rangeDays == null ? first : addDays(today, -(rangeDays - 1));

  // Today.
  const t = { reviews: 0, again: 0, correct: null as number | null, timeMs: 0, learn: 0, review: 0, relearn: 0, new: 0 };
  for (const r of reviews) {
    if (r.t < today) continue;
    t.reviews++;
    if (r.r === 1) t.again++;
    t.timeMs += r.ms ?? 0;
    if (r.before === 'new') t.new++;
    else if (r.before === 'learning') t.learn++;
    else if (r.before === 'relearning') t.relearn++;
    else t.review++;
  }
  t.correct = t.reviews ? (t.reviews - t.again) / t.reviews : null;

  // Days in range.
  const days: DayReviews[] = [];
  const byDay = new Map<number, DayReviews>();
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const row = { day: d, learn: 0, young: 0, mature: 0, relearn: 0, timeMs: 0 };
    days.push(row);
    byDay.set(d, row);
  }
  const retention = { young: { pass: 0, total: 0 }, mature: { pass: 0, total: 0 } };
  const buttons = { learn: [0, 0, 0, 0], young: [0, 0, 0, 0], mature: [0, 0, 0, 0] };
  for (const r of reviews) {
    if (r.t < start) continue;
    const row = byDay.get(dayStart(r.t, hour));
    const kind = r.before === 'new' || r.before === 'learning' ? 'learn' : r.before === 'relearning' ? 'relearn' : r.prevIvl >= MATURE_DAYS ? 'mature' : 'young';
    if (row) {
      row[kind]++;
      row.timeMs += r.ms ?? 0;
    }
    if (kind === 'young' || kind === 'mature') {
      retention[kind].total++;
      if (r.r > 1) retention[kind].pass++;
      buttons[kind][r.r - 1]++;
    } else if (kind === 'learn') buttons.learn[r.r - 1]++;
  }
  const hours = Array.from({ length: 24 }, () => ({ total: 0, pass: 0 }));
  for (const r of reviews) {
    if (r.t < start) continue;
    const h = hours[new Date(r.t).getHours()];
    h.total++;
    if (r.r > 1) h.pass++;
  }
  const periods: { label: string; from: number; to: number }[] = [
    { label: 'Today', from: today, to: Infinity },
    { label: 'Yesterday', from: addDays(today, -1), to: today },
    { label: 'Last 7 days', from: addDays(today, -6), to: Infinity },
    { label: 'Last 30 days', from: addDays(today, -29), to: Infinity },
    { label: 'Last year', from: addDays(today, -364), to: Infinity },
    { label: 'All time', from: -Infinity, to: Infinity },
  ];
  const trueRetention = periods.map(({ label, from, to }) => {
    const row = { label, young: { pass: 0, total: 0 }, mature: { pass: 0, total: 0 } };
    for (const r of reviews) {
      if (r.t < from || r.t >= to || r.before !== 'review') continue;
      const k = r.prevIvl >= MATURE_DAYS ? row.mature : row.young;
      k.total++;
      if (r.r > 1) k.pass++;
    }
    return row;
  });
  const studied = new Set(reviews.map((r) => dayStart(r.t, hour)));
  let streak = 0;
  for (let d = studied.has(today) ? today : addDays(today, -1); studied.has(d); d = addDays(d, -1)) streak++;
  const inRange = days.filter((d) => studied.has(d.day)).length;

  // Cards now.
  const counts = { new: 0, learning: 0, relearning: 0, young: 0, mature: 0, suspended: 0, buried: 0 };
  const horizon = Math.max(31, Math.min(rangeDays ?? 365, 365));
  const futureDue = new Array<number>(horizon).fill(0);
  let overdue = 0;
  const ivls: number[] = [];
  const stab: number[] = [];
  const diff: number[] = [];
  const retr: number[] = [];
  for (const c of cards) {
    const s = states.get(c.id);
    if (!s || s.fsrs.state === State.New) {
      if (s?.suspended) counts.suspended++;
      else counts.new++;
      continue;
    }
    if (s.suspended) counts.suspended++;
    else if (s.buriedUntil && s.buriedUntil > now) counts.buried++;
    else if (s.fsrs.state === State.Learning) counts.learning++;
    else if (s.fsrs.state === State.Relearning) counts.relearning++;
    else if (s.fsrs.scheduled_days >= MATURE_DAYS) counts.mature++;
    else counts.young++;
    stab.push(s.fsrs.stability);
    diff.push(s.fsrs.difficulty);
    const r = retrievability(s, now, input.presetOf(c));
    if (r != null) retr.push(r * 100);
    if (s.fsrs.state === State.Review) ivls.push(s.fsrs.scheduled_days);
    if (s.suspended) continue;
    const due = s.fsrs.due.getTime();
    if (due < today) overdue++;
    const idx = due < tomorrow ? 0 : Math.round((dayStart(due, hour) - today) / 86400000);
    if (idx < horizon) futureDue[idx]++;
  }
  return {
    today: t,
    futureDue,
    overdue,
    days,
    streak,
    daysStudied: days.length ? inRange / days.length : 0,
    counts,
    intervals: histogram(ivls, DAY_EDGES),
    stability: histogram(stab, DAY_EDGES),
    difficulty: histogram(diff, [1, 2, 3, 4, 5, 6, 7, 8, 9, Infinity]),
    retrievability: histogram(retr, [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, Infinity]),
    retention,
    buttons,
    hours,
    trueRetention,
  };
}
