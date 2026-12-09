// Spaced repetition: the review log, FSRS replay and the study queue. Isomorphic.
//
// Card state is never stored in notes. Every answer and action is an event in an append-only
// log (one file per device per month, see review-store.ts), and the state of every card is
// rebuilt by replaying all events in time order through FSRS. Replay is deterministic, so
// devices that have synced the same events agree on every card, whatever order they arrived in.
import { fsrs, createEmptyCard, Rating, State, type Card as FsrsCard, type FSRS, type Grade, type StepUnit } from 'ts-fsrs';
import { inDeck, type CardRecord } from './cards';

export type ReviewRating = 1 | 2 | 3 | 4;

interface EventBase {
  v: 1;
  /** Unique: `<device>:<time>:<seq>`. */
  id: string;
  /** Epoch milliseconds. */
  t: number;
  card: string;
}
export type ReviewEvent =
  | (EventBase & { k: 'review'; r: ReviewRating; ms?: number })
  | (EventBase & { k: 'bury' | 'unbury' | 'suspend' | 'unsuspend' })
  | (EventBase & { k: 'undo'; of: string });

export interface ReviewSettings {
  /** Which notes hold cards: tagged #cards / `cards: true`, or every note. */
  scope: 'tagged' | 'all';
  newPerDay: number;
  reviewsPerDay: number;
  /** Desired retention, 0.7–0.99. */
  retention: number;
  /** Hour (0–23) when a new study day starts. */
  dayStartHour: number;
  /** Space-separated steps such as `1m 10m`. */
  learningSteps: string;
  relearningSteps: string;
  /** Days. */
  maxInterval: number;
  /** Minutes a learning card may be shown early when nothing else is due. */
  learnAheadMins: number;
}

export const DEFAULT_REVIEW_SETTINGS: ReviewSettings = {
  scope: 'tagged',
  newPerDay: 20,
  reviewsPerDay: 200,
  retention: 0.9,
  dayStartHour: 4,
  learningSteps: '1m 10m',
  relearningSteps: '10m',
  maxInterval: 36500,
  learnAheadMins: 20,
};

export type CardStateName = 'new' | 'learning' | 'review' | 'relearning';

export interface CardState {
  fsrs: FsrsCard;
  suspended: boolean;
  /** Hidden until this time (epoch ms). */
  buriedUntil?: number;
  /** First review (epoch ms). */
  introduced?: number;
  lastRating?: ReviewRating;
}

export interface ReviewEntry {
  card: string;
  t: number;
  r: ReviewRating;
  ms?: number;
  /** State before the answer. */
  before: CardStateName;
  /** Interval set by the answer, in days (fractional for learning steps). */
  ivl: number;
}

export function parseSteps(s: string): StepUnit[] {
  return s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter((x) => /^\d+(\.\d+)?[mhd]$/.test(x)) as StepUnit[];
}

export function scheduler(settings: ReviewSettings): FSRS {
  return fsrs({
    request_retention: Math.min(0.99, Math.max(0.7, settings.retention)),
    maximum_interval: Math.max(1, Math.round(settings.maxInterval)),
    enable_fuzz: true,
    enable_short_term: true,
    learning_steps: parseSteps(settings.learningSteps),
    relearning_steps: parseSteps(settings.relearningSteps),
  });
}

export const stateName = (s: State): CardStateName =>
  s === State.New ? 'new' : s === State.Learning ? 'learning' : s === State.Review ? 'review' : 'relearning';

/** Start of the study day containing `now`. */
export function dayStart(now: number, hour: number): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}
export function nextDayStart(now: number, hour: number): number {
  const d = new Date(dayStart(now, hour));
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function sortEvents(events: ReviewEvent[]): ReviewEvent[] {
  return [...events].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const newCardState = (t = 0): CardState => ({ fsrs: createEmptyCard<FsrsCard>(new Date(t)), suspended: false });

/** Applies one event to a card's state. Returns the review entry for answers. */
export function applyEvent(f: FSRS, state: CardState, ev: ReviewEvent, hour: number): ReviewEntry | null {
  switch (ev.k) {
    case 'review': {
      const before = stateName(state.fsrs.state);
      const next = f.next(state.fsrs, new Date(ev.t), ev.r as Grade).card;
      state.fsrs = next;
      state.lastRating = ev.r;
      state.introduced ??= ev.t;
      state.buriedUntil = undefined;
      return { card: ev.card, t: ev.t, r: ev.r, ms: ev.ms, before, ivl: (next.due.getTime() - ev.t) / 86400000 };
    }
    case 'bury':
      state.buriedUntil = nextDayStart(ev.t, hour);
      return null;
    case 'unbury':
      state.buriedUntil = undefined;
      return null;
    case 'suspend':
      state.suspended = true;
      return null;
    case 'unsuspend':
      state.suspended = false;
      return null;
    default:
      return null;
  }
}

/** Rebuilds every card's state from the log. */
export function replay(events: ReviewEvent[], settings: ReviewSettings): { states: Map<string, CardState>; reviews: ReviewEntry[] } {
  const f = scheduler(settings);
  const undone = new Set(events.filter((e) => e.k === 'undo').map((e) => (e as { of: string }).of));
  const states = new Map<string, CardState>();
  const reviews: ReviewEntry[] = [];
  for (const ev of sortEvents(events)) {
    if (ev.k === 'undo' || undone.has(ev.id)) continue;
    let s = states.get(ev.card);
    if (!s) states.set(ev.card, (s = newCardState(ev.t)));
    const entry = applyEvent(f, s, ev, settings.dayStartHour);
    if (entry) reviews.push(entry);
  }
  return { states, reviews };
}

/** What each answer would do: the due time per rating. */
export function previewAnswers(state: CardState | undefined, now: number, settings: ReviewSettings): Record<ReviewRating, number> {
  const f = scheduler(settings);
  const card = state?.fsrs ?? createEmptyCard<FsrsCard>(new Date(now));
  const p = f.repeat(card, new Date(now));
  return {
    1: p[Rating.Again].card.due.getTime(),
    2: p[Rating.Hard].card.due.getTime(),
    3: p[Rating.Good].card.due.getTime(),
    4: p[Rating.Easy].card.due.getTime(),
  };
}

/** Probability of recall now (0–1), or null for unseen cards. */
export function retrievability(state: CardState | undefined, now: number, settings: ReviewSettings): number | null {
  if (!state || state.fsrs.state === State.New) return null;
  return scheduler(settings).get_retrievability(state.fsrs as FsrsCard, new Date(now), false);
}

/** "1m", "10m", "3h", "4d", "2.1mo", "1.5y". */
export function formatInterval(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = ms / 3600000;
  if (h < 24) return `${Math.round(h)}h`;
  const d = ms / 86400000;
  if (d < 30) return `${Math.round(d)}d`;
  if (d < 365) return `${Math.round((d / 30) * 10) / 10}mo`;
  return `${Math.round((d / 365) * 10) / 10}y`;
}

export interface StudyCard {
  card: CardRecord;
  state: 'new' | 'learning' | 'review' | 'relearning';
  /** Due time for each answer (epoch ms). */
  next: Record<ReviewRating, number>;
  reps: number;
  lapses: number;
  retrievability: number | null;
}

export interface StudyStep {
  card: StudyCard | null;
  counts: DeckCounts;
  /** Whether this session has an answer or action to undo. */
  canUndo: boolean;
}

// ---------- queue ----------

export interface DeckCounts {
  new: number;
  learn: number;
  due: number;
}

export interface DeckNode extends DeckCounts {
  name: string;
  /** Full deck path. */
  path: string;
  /** Cards in this deck and below, any state. */
  total: number;
  children: DeckNode[];
}

type Bucket = 'learn' | 'due' | 'new' | null;

function bucket(card: CardRecord, s: CardState | undefined, now: number, end: number): Bucket {
  if (!s) return 'new';
  if (s.suspended || (s.buriedUntil && s.buriedUntil > now)) return null;
  const st = s.fsrs.state;
  if (st === State.New) return 'new';
  const due = s.fsrs.due.getTime();
  if (st === State.Learning || st === State.Relearning) return due < end ? 'learn' : null;
  return due < end ? 'due' : null;
}

/** New cards introduced and reviews answered today, per card id. */
export function todaysWork(reviews: ReviewEntry[], start: number): { introduced: Set<string>; reviewed: Set<string> } {
  const introduced = new Set<string>();
  const reviewed = new Set<string>();
  for (const r of reviews) {
    if (r.t < start) continue;
    if (r.before === 'new') introduced.add(r.card);
    else if (r.before === 'review') reviewed.add(r.card);
  }
  return { introduced, reviewed };
}

export interface QueueInput {
  cards: CardRecord[];
  states: Map<string, CardState>;
  reviews: ReviewEntry[];
  settings: ReviewSettings;
  now: number;
}

/** Counts for a deck (and its subdecks), after daily limits. */
export function deckCounts(input: QueueInput, deck: string): DeckCounts {
  const { cards, states, settings, now } = input;
  const end = nextDayStart(now, settings.dayStartHour);
  const done = todaysWork(input.reviews, dayStart(now, settings.dayStartHour));
  const ids = new Set<string>();
  let n = 0;
  let learn = 0;
  let due = 0;
  for (const c of cards) {
    if (!inDeck(c.deck, deck)) continue;
    ids.add(c.id);
    const b = bucket(c, states.get(c.id), now, end);
    if (b === 'new') n++;
    else if (b === 'learn') learn++;
    else if (b === 'due') due++;
  }
  let introduced = 0;
  let reviewed = 0;
  for (const id of done.introduced) if (ids.has(id)) introduced++;
  for (const id of done.reviewed) if (ids.has(id)) reviewed++;
  return {
    new: Math.max(0, Math.min(n, settings.newPerDay - introduced)),
    learn,
    due: Math.max(0, Math.min(due, settings.reviewsPerDay - reviewed)),
  };
}

/** The deck tree with counts. */
export function deckTree(input: QueueInput): DeckNode[] {
  const paths = new Set<string>();
  for (const c of input.cards) {
    const parts = c.deck.split('/');
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join('/'));
  }
  const totals = new Map<string, number>();
  for (const c of input.cards) {
    const parts = c.deck.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join('/');
      totals.set(p, (totals.get(p) ?? 0) + 1);
    }
  }
  const nodes = new Map<string, DeckNode>();
  for (const p of [...paths].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
    nodes.set(p, { name: p.split('/').pop()!, path: p, total: totals.get(p) ?? 0, children: [], ...deckCounts(input, p) });
  }
  const roots: DeckNode[] = [];
  for (const [p, node] of nodes) {
    const parent = p.includes('/') ? nodes.get(p.slice(0, p.lastIndexOf('/'))) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  return roots;
}

/**
 * The next card to study in `deck` (`''` = everything): learning cards that are due, then
 * reviews due today, then new cards within the daily limit, then learning cards due within
 * the learn-ahead window.
 */
export function nextCard(input: QueueInput, deck: string, skip: Set<string> = new Set()): CardRecord | null {
  const { cards, states, settings, now } = input;
  const end = nextDayStart(now, settings.dayStartHour);
  const counts = deckCounts(input, deck);
  const pool = cards.filter((c) => inDeck(c.deck, deck) && !skip.has(c.id));
  const due = (c: CardRecord) => states.get(c.id)?.fsrs.due.getTime() ?? 0;
  const learning = pool.filter((c) => bucket(c, states.get(c.id), now, end) === 'learn').sort((a, b) => due(a) - due(b));
  const learnNow = learning.find((c) => due(c) <= now);
  if (learnNow) return learnNow;
  if (counts.due > 0) {
    const reviews = pool.filter((c) => bucket(c, states.get(c.id), now, end) === 'due').sort((a, b) => due(a) - due(b) || (a.id < b.id ? -1 : 1));
    if (reviews.length) return reviews[0];
  }
  if (counts.new > 0) {
    // Order gathered: deck, then note, then position in the note.
    const fresh = pool.filter((c) => bucket(c, states.get(c.id), now, end) === 'new');
    fresh.sort((a, b) => a.deck.localeCompare(b.deck) || a.notePath.localeCompare(b.notePath) || a.line - b.line || a.ord - b.ord);
    if (fresh.length) return fresh[0];
  }
  const ahead = learning.find((c) => due(c) <= now + settings.learnAheadMins * 60000);
  return ahead ?? null;
}
