// Spaced repetition: the review log, FSRS replay and the study queue. Isomorphic.
//
// Card state is never stored in notes. Every answer and action is an event in an append-only
// log (one file per device per month, see review-store.ts), and the state of every card is
// rebuilt by replaying all events in time order through FSRS. Replay is deterministic, so
// devices that have synced the same events agree on every card, whatever order they arrived in.
import { fsrs, createEmptyCard, Rating, State, type Card as FsrsCard, type FSRS, type Grade, type StepUnit } from 'ts-fsrs';
import { hashText, inDeck, type CardRecord } from './cards';

export type ReviewRating = 1 | 2 | 3 | 4;

/** Flag colours (0 = none). Words always go with the colour in the interface. */
export const FLAGS = ['', 'Red', 'Orange', 'Green', 'Blue', 'Pink', 'Turquoise'] as const;
export type FlagNumber = 0 | 1 | 2 | 3 | 4 | 5 | 6;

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
  | (EventBase & { k: 'flag'; f: FlagNumber })
  /** Set due date: due at `at`; with `ivl`, the interval is reset to that many days too. */
  | (EventBase & { k: 'due'; at: number; ivl?: number })
  /** Reset to a new card; `counts` also clears reps and lapses. */
  | (EventBase & { k: 'forget'; counts?: boolean })
  /** Position among new cards (lower comes first). */
  | (EventBase & { k: 'reposition'; pos: number })
  | (EventBase & { k: 'undo'; of: string });

// ---------- presets ----------

export type Mix = 'mix' | 'before' | 'after';
export type NewGather = 'deck' | 'added' | 'random-notes' | 'random-cards';
export type NewSort = 'gathered' | 'card-type' | 'random';
export type ReviewSort = 'due' | 'deck' | 'retrievability' | 'interval-asc' | 'interval-desc' | 'random';

/** Options a deck can share with others. The hive's own review settings are the Default preset. */
export interface ReviewPreset {
  newPerDay: number;
  reviewsPerDay: number;
  /** Let new cards through even when the review limit is used up. */
  newIgnoreReviewLimit: boolean;
  /** When studying a subdeck, the limits of the decks above it apply too. */
  limitsStartFromTop: boolean;
  /** Desired retention, 0.7–0.99. */
  retention: number;
  /** Space-separated steps such as `1m 10m`. */
  learningSteps: string;
  relearningSteps: string;
  /** Days. */
  maxInterval: number;
  newGather: NewGather;
  newSort: NewSort;
  /** New cards relative to reviews. */
  newMix: Mix;
  /** Learning cards with steps of a day or more, relative to reviews. */
  interdayMix: Mix;
  reviewSort: ReviewSort;
  /** After an answer, hide the card's siblings until tomorrow. */
  buryNew: boolean;
  buryReview: boolean;
  buryInterday: boolean;
  /** Lapses that make a card a leech (0 = never). */
  leechThreshold: number;
  leechAction: 'tag' | 'suspend';
  /** Answers longer than this count as this long. */
  maxAnswerSecs: number;
  showTimer: boolean;
  /** Play a card's sounds and read its text aloud when it is shown. */
  autoplay: boolean;
  /** When replaying the answer side, play the question's sounds too. */
  replayQuestion: boolean;
}

export interface NamedPreset extends ReviewPreset {
  id: string;
  name: string;
}

export type SessionOrder = 'random' | 'due' | 'added' | 'retrievability' | 'interval-asc' | 'interval-desc' | 'lapses' | 'reviews';

/** A saved search to study (Anki's filtered decks). Cards stay in their decks. */
export interface StudySession {
  id: string;
  name: string;
  search: string;
  limit: number;
  order: SessionOrder;
  /** Optional second search, filled after the first. */
  second?: { search: string; limit: number; order: SessionOrder };
  /** Answers count towards scheduling; when off, the session is a preview. */
  reschedule: boolean;
  /** Preview mode: seconds before a card answered Again / Hard / Good comes back (0 = done). */
  previewSecs?: [number, number, number];
}

export interface ReviewSettings extends ReviewPreset {
  /** Which notes hold cards: tagged #cards / `cards: true`, or every note. */
  scope: 'tagged' | 'all';
  /** Hour (0–23) when a new study day starts. */
  dayStartHour: number;
  /** Minutes a learning card may be shown early when nothing else is due. */
  learnAheadMins: number;
  presets: NamedPreset[];
  /** Deck path → preset id. A deck without one uses its nearest parent's, else Default. */
  deckPresets: Record<string, string>;
  sessions: StudySession[];
  /** Today-only extra limits from custom study. */
  extend: { day: number; deck: string; new: number; review: number }[];
}

export const DEFAULT_PRESET: ReviewPreset = {
  newPerDay: 20,
  reviewsPerDay: 200,
  newIgnoreReviewLimit: false,
  limitsStartFromTop: false,
  retention: 0.9,
  learningSteps: '1m 10m',
  relearningSteps: '10m',
  maxInterval: 36500,
  newGather: 'deck',
  newSort: 'gathered',
  newMix: 'mix',
  interdayMix: 'mix',
  reviewSort: 'due',
  buryNew: false,
  buryReview: false,
  buryInterday: false,
  leechThreshold: 8,
  leechAction: 'tag',
  maxAnswerSecs: 60,
  showTimer: false,
  autoplay: true,
  replayQuestion: true,
};

export const DEFAULT_REVIEW_SETTINGS: ReviewSettings = {
  ...DEFAULT_PRESET,
  scope: 'tagged',
  dayStartHour: 4,
  learnAheadMins: 20,
  presets: [],
  deckPresets: {},
  sessions: [],
  extend: [],
};

export const PRESET_KEYS = Object.keys(DEFAULT_PRESET) as (keyof ReviewPreset)[];

/** The preset a deck uses, with its id and name (`default` / `Default` for the hive settings). */
export function presetFor(settings: ReviewSettings, deck: string): NamedPreset {
  let d = deck;
  for (;;) {
    const id = settings.deckPresets?.[d];
    // 'default' set on a deck stops the walk, so a subdeck can opt out of its parent's preset.
    if (id === 'default') break;
    if (id) {
      const p = settings.presets?.find((x) => x.id === id);
      if (p) return { ...DEFAULT_PRESET, ...p };
    }
    if (!d) break;
    d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
  }
  const base = {} as Record<string, unknown>;
  for (const k of PRESET_KEYS) base[k] = settings[k] ?? DEFAULT_PRESET[k];
  return { ...(base as unknown as ReviewPreset), id: 'default', name: 'Default' };
}

export function parseSteps(s: string): StepUnit[] {
  return s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter((x) => /^\d+(\.\d+)?[mhd]$/.test(x)) as StepUnit[];
}

const schedulers = new Map<string, FSRS>();
export function scheduler(p: Pick<ReviewPreset, 'retention' | 'maxInterval' | 'learningSteps' | 'relearningSteps'>): FSRS {
  const key = `${p.retention}|${p.maxInterval}|${p.learningSteps}|${p.relearningSteps}`;
  let f = schedulers.get(key);
  if (!f) {
    f = fsrs({
      request_retention: Math.min(0.99, Math.max(0.7, p.retention)),
      maximum_interval: Math.max(1, Math.round(p.maxInterval)),
      enable_fuzz: true,
      enable_short_term: true,
      learning_steps: parseSteps(p.learningSteps),
      relearning_steps: parseSteps(p.relearningSteps),
    });
    if (schedulers.size > 32) schedulers.clear();
    schedulers.set(key, f);
  }
  return f;
}

export type CardStateName = 'new' | 'learning' | 'review' | 'relearning';

export const stateName = (s: State): CardStateName =>
  s === State.New ? 'new' : s === State.Learning ? 'learning' : s === State.Review ? 'review' : 'relearning';

/** Start of the study day containing `now`. */
export function dayStart(now: number, hour: number): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}
/** Calendar days later (DST-safe). */
export function addDays(t: number, days: number): number {
  const d = new Date(t);
  d.setDate(d.getDate() + days);
  return d.getTime();
}
export function nextDayStart(now: number, hour: number): number {
  return addDays(dayStart(now, hour), 1);
}
/** Whole study days from the day containing `from` to the day containing `to`. */
export function daysBetween(from: number, to: number, hour: number): number {
  return Math.round((dayStart(to, hour) - dayStart(from, hour)) / 86400000);
}

export function sortEvents(events: ReviewEvent[]): ReviewEvent[] {
  return [...events].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface CardState {
  fsrs: FsrsCard;
  suspended: boolean;
  /** Hidden until this time (epoch ms). */
  buriedUntil?: number;
  /** First review (epoch ms). */
  introduced?: number;
  lastRating?: ReviewRating;
  flag: FlagNumber;
  /** Position among new cards, when repositioned. */
  pos?: number;
  /** Lapsed often enough to be a leech. */
  leech?: boolean;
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
  /** Stability and difficulty after the answer. */
  s: number;
  d: number;
  /** This answer made the card a leech. */
  leech?: boolean;
}

export const newCardState = (t = 0): CardState => ({ fsrs: createEmptyCard<FsrsCard>(new Date(t)), suspended: false, flag: 0 });

/** Whether this lapse count makes a card a leech: at the threshold, then every half threshold. */
export function isLeechLapse(lapses: number, threshold: number): boolean {
  if (threshold <= 0 || lapses < threshold) return false;
  return (lapses - threshold) % Math.max(1, Math.floor(threshold / 2)) === 0;
}

/** Applies one event to a card's state. Returns the review entry for answers. */
export function applyEvent(preset: ReviewPreset, state: CardState, ev: ReviewEvent, hour: number): ReviewEntry | null {
  switch (ev.k) {
    case 'review': {
      const before = stateName(state.fsrs.state);
      const lapsesBefore = state.fsrs.lapses;
      const next = scheduler(preset).next(state.fsrs, new Date(ev.t), ev.r as Grade).card;
      state.fsrs = next;
      state.lastRating = ev.r;
      state.introduced ??= ev.t;
      state.buriedUntil = undefined;
      state.pos = undefined;
      const leech = next.lapses > lapsesBefore && isLeechLapse(next.lapses, preset.leechThreshold);
      if (leech) state.leech = true;
      return {
        card: ev.card,
        t: ev.t,
        r: ev.r,
        ms: ev.ms,
        before,
        ivl: (next.due.getTime() - ev.t) / 86400000,
        s: next.stability,
        d: next.difficulty,
        ...(leech ? { leech: true } : {}),
      };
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
    case 'flag':
      state.flag = ev.f;
      return null;
    case 'due': {
      const f = scheduler(preset);
      const c = { ...state.fsrs };
      c.due = new Date(ev.at);
      if (c.state !== State.Review) {
        // A new or learning card becomes a review card due then.
        const days = Math.max(1, Math.round((ev.at - ev.t) / 86400000));
        if (c.state === State.New) {
          c.difficulty = f.init_difficulty(Rating.Good);
          c.stability = Math.max(f.init_stability(Rating.Good), days);
        }
        c.state = State.Review;
        c.learning_steps = 0;
        c.scheduled_days = days;
        c.last_review ??= new Date(ev.t);
        state.introduced ??= ev.t;
      }
      if (ev.ivl != null) {
        c.scheduled_days = Math.max(0, Math.round(ev.ivl));
        c.last_review = new Date(ev.t);
      }
      state.fsrs = c;
      state.buriedUntil = undefined;
      state.pos = undefined;
      return null;
    }
    case 'forget': {
      const c = createEmptyCard<FsrsCard>(new Date(ev.t));
      if (!ev.counts) {
        c.reps = state.fsrs.reps;
        c.lapses = state.fsrs.lapses;
      } else {
        state.leech = undefined;
      }
      state.fsrs = c;
      state.buriedUntil = undefined;
      return null;
    }
    case 'reposition':
      if (state.fsrs.state === State.New) state.pos = ev.pos;
      return null;
    default:
      return null;
  }
}

/** Rebuilds every card's state from the log. `deckOf` gives a card's deck, for its preset. */
export function replay(
  events: ReviewEvent[],
  settings: ReviewSettings,
  deckOf: (card: string) => string | undefined = () => undefined,
): { states: Map<string, CardState>; reviews: ReviewEntry[] } {
  const undone = new Set(events.filter((e) => e.k === 'undo').map((e) => (e as { of: string }).of));
  const states = new Map<string, CardState>();
  const reviews: ReviewEntry[] = [];
  const presets = new Map<string, ReviewPreset>();
  const preset = (card: string) => {
    const deck = deckOf(card) ?? '';
    let p = presets.get(deck);
    if (!p) presets.set(deck, (p = presetFor(settings, deck)));
    return p;
  };
  for (const ev of sortEvents(events)) {
    if (ev.k === 'undo' || undone.has(ev.id)) continue;
    let s = states.get(ev.card);
    if (!s) states.set(ev.card, (s = newCardState(ev.t)));
    const entry = applyEvent(preset(ev.card), s, ev, settings.dayStartHour);
    if (entry) reviews.push(entry);
  }
  return { states, reviews };
}

/** What each answer would do: the due time per rating. */
export function previewAnswers(state: CardState | undefined, now: number, preset: ReviewPreset): Record<ReviewRating, number> {
  const f = scheduler(preset);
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
export function retrievability(state: CardState | undefined, now: number, preset: ReviewPreset = DEFAULT_PRESET): number | null {
  if (!state || state.fsrs.state === State.New || !state.fsrs.last_review) return null;
  return scheduler(preset).get_retrievability(state.fsrs as FsrsCard, new Date(now), false);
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
  state: CardStateName;
  /** Due time for each answer (epoch ms). */
  next: Record<ReviewRating, number>;
  reps: number;
  lapses: number;
  retrievability: number | null;
  flag: FlagNumber;
  marked: boolean;
  /** Seconds after which the answer time stops counting, and whether to show a timer. */
  maxAnswerSecs: number;
  showTimer: boolean;
  autoplay: boolean;
  replayQuestion: boolean;
  /** For cards a card type makes: the templates and styling to draw them with, and the note's tags. */
  face?: { front: string; back: string; css: string; tags: string[] };
}

export interface StudyStep {
  card: StudyCard | null;
  counts: DeckCounts;
  /** Whether this session has an answer or action to undo. */
  canUndo: boolean;
}

export type HistoryItem = ReviewEntry | { card: string; t: number; manual: 'due' | 'forget' | 'reposition' };

/** Everything the card info panel shows. */
export interface CardInfo {
  card: CardRecord;
  state: CardStateName;
  due: number | null;
  /** Scheduled interval, days. */
  interval: number;
  stability: number | null;
  difficulty: number | null;
  retrievability: number | null;
  reps: number;
  lapses: number;
  introduced?: number;
  lastReview?: number;
  flag: FlagNumber;
  suspended: boolean;
  buried: boolean;
  leech: boolean;
  marked: boolean;
  pos?: number;
  preset: string;
  history: HistoryItem[];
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
  /** Name of the preset this deck uses. */
  preset: string;
  children: DeckNode[];
}

type Bucket = 'learn' | 'interday' | 'due' | 'new' | null;

/** A learning card whose current step spans to a later day. */
function isInterday(s: CardState, hour: number): boolean {
  const last = s.fsrs.last_review?.getTime();
  return last != null && s.fsrs.due.getTime() >= nextDayStart(last, hour);
}

function bucket(s: CardState | undefined, now: number, end: number, hour: number): Bucket {
  if (!s) return 'new';
  if (s.suspended || (s.buriedUntil && s.buriedUntil > now)) return null;
  const st = s.fsrs.state;
  if (st === State.New) return 'new';
  if (s.fsrs.due.getTime() >= end) return null;
  if (st === State.Learning || st === State.Relearning) return isInterday(s, hour) ? 'interday' : 'learn';
  return 'due';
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
  /** When a card's note was created, for the "added" new-card order. */
  added?: (card: CardRecord) => number;
}

/** Deterministic per-day shuffle key. */
const shuffleKey = (id: string, day: number) => hashText(`${id}:${day}`);

function sortNew(list: CardRecord[], p: ReviewPreset, input: QueueInput, day: number): CardRecord[] {
  const pos = (c: CardRecord) => input.states.get(c.id)?.pos;
  const gathered = [...list];
  switch (p.newGather) {
    case 'added':
      if (input.added) gathered.sort((a, b) => input.added!(a) - input.added!(b) || a.line - b.line || a.ord - b.ord);
      break;
    case 'random-notes':
      gathered.sort((a, b) => shuffleKey(a.notePath, day).localeCompare(shuffleKey(b.notePath, day)) || a.line - b.line || a.ord - b.ord);
      break;
    case 'random-cards':
      gathered.sort((a, b) => shuffleKey(a.id, day).localeCompare(shuffleKey(b.id, day)));
      break;
    default:
      gathered.sort((a, b) => a.deck.localeCompare(b.deck) || a.notePath.localeCompare(b.notePath) || a.line - b.line || a.ord - b.ord);
  }
  const index = new Map(gathered.map((c, i) => [c.id, i]));
  const sorted = [...gathered];
  if (p.newSort === 'card-type') sorted.sort((a, b) => a.ord - b.ord || index.get(a.id)! - index.get(b.id)!);
  else if (p.newSort === 'random') sorted.sort((a, b) => shuffleKey(a.id, day + 1).localeCompare(shuffleKey(b.id, day + 1)));
  // Repositioned cards come first, in position order (the sort is stable).
  return sorted.sort((a, b) => (pos(a) ?? Infinity) - (pos(b) ?? Infinity));
}

function sortReviews(list: CardRecord[], p: ReviewPreset, input: QueueInput, day: number): CardRecord[] {
  const st = (c: CardRecord) => input.states.get(c.id)!;
  const due = (c: CardRecord) => st(c).fsrs.due.getTime();
  const ivl = (c: CardRecord) => st(c).fsrs.scheduled_days;
  const tie = (a: CardRecord, b: CardRecord) => shuffleKey(a.id, day).localeCompare(shuffleKey(b.id, day));
  const out = [...list];
  switch (p.reviewSort) {
    case 'deck':
      return out.sort((a, b) => a.deck.localeCompare(b.deck) || due(a) - due(b) || tie(a, b));
    case 'retrievability': {
      const r = new Map(out.map((c) => [c.id, retrievability(st(c), input.now, p) ?? 1]));
      return out.sort((a, b) => r.get(a.id)! - r.get(b.id)! || tie(a, b));
    }
    case 'interval-asc':
      return out.sort((a, b) => ivl(a) - ivl(b) || tie(a, b));
    case 'interval-desc':
      return out.sort((a, b) => ivl(b) - ivl(a) || tie(a, b));
    case 'random':
      return out.sort(tie);
    default:
      // Due day first; shuffled within a day so cards added together don't stay together.
      return out.sort((a, b) => daysBetween(due(b), due(a), input.settings.dayStartHour) || tie(a, b));
  }
}

interface Gathered {
  learn: CardRecord[];
  interday: CardRecord[];
  due: CardRecord[];
  news: CardRecord[];
}

interface Built {
  tree: DeckNode[];
  /** Limited queues per deck path ('' = all decks). */
  queues: Map<string, Gathered>;
}

/**
 * Builds the deck tree and each deck's limited queue in one pass. Each deck's limits come from
 * its own preset and cap what its subdecks (already capped by theirs) contribute.
 */
export function buildQueues(input: QueueInput): Built {
  const { cards, states, settings, now } = input;
  const hour = settings.dayStartHour;
  const start = dayStart(now, hour);
  const end = nextDayStart(now, hour);
  const day = Math.round(start / 86400000);
  const done = todaysWork(input.reviews, start);

  const own = new Map<string, CardRecord[]>();
  const paths = new Set<string>();
  for (const c of cards) {
    if (!own.has(c.deck)) own.set(c.deck, []);
    own.get(c.deck)!.push(c);
    const parts = c.deck.split('/');
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join('/'));
  }
  const childrenOf = new Map<string, string[]>();
  for (const p of [...paths].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
    const parent = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    if (!childrenOf.has(parent)) childrenOf.set(parent, []);
    childrenOf.get(parent)!.push(p);
  }
  const deckOfCard = new Map(cards.map((c) => [c.id, c.deck]));
  const doneIn = (deck: string) => {
    let n = 0;
    let r = 0;
    for (const id of done.introduced) if (inDeck(deckOfCard.get(id) ?? '', deck)) n++;
    for (const id of done.reviewed) if (inDeck(deckOfCard.get(id) ?? '', deck)) r++;
    return { n, r };
  };
  const remaining = new Map<string, { n: number; r: number; p: NamedPreset }>();
  const limitOf = (deck: string) => {
    let v = remaining.get(deck);
    if (!v) {
      const p = presetFor(settings, deck);
      const d = doneIn(deck);
      let xn = 0;
      let xr = 0;
      for (const e of settings.extend ?? []) {
        if (e.day === start && inDeck(deck, e.deck)) {
          xn += e.new;
          xr += e.review;
        }
      }
      v = { n: Math.max(0, p.newPerDay + xn - d.n), r: Math.max(0, p.reviewsPerDay + xr - d.r), p };
      remaining.set(deck, v);
    }
    return v;
  };

  const queues = new Map<string, Gathered>();
  const totals = new Map<string, number>();
  const gather = (deck: string): Gathered => {
    const g: Gathered = { learn: [], interday: [], due: [], news: [] };
    let total = 0;
    for (const c of own.get(deck) ?? []) {
      total++;
      const b = bucket(states.get(c.id), now, end, hour);
      if (b === 'new') g.news.push(c);
      else if (b === 'learn') g.learn.push(c);
      else if (b === 'interday') g.interday.push(c);
      else if (b === 'due') g.due.push(c);
    }
    for (const child of childrenOf.get(deck) ?? []) {
      const cg = gather(child);
      total += totals.get(child) ?? 0;
      g.learn.push(...cg.learn);
      g.interday.push(...cg.interday);
      g.due.push(...cg.due);
      g.news.push(...cg.news);
    }
    totals.set(deck, total);
    if (deck) {
      const lim = limitOf(deck);
      // Interday learning cards share the review limit, ahead of reviews.
      let r = lim.r;
      g.interday = sortReviews(g.interday, lim.p, input, day).slice(0, r);
      r -= g.interday.length;
      g.due = sortReviews(g.due, lim.p, input, day).slice(0, r);
      r -= g.due.length;
      g.news = sortNew(g.news, lim.p, input, day).slice(0, lim.p.newIgnoreReviewLimit ? lim.n : Math.min(lim.n, r));
    }
    queues.set(deck, g);
    return g;
  };
  gather('');

  const node = (path: string): DeckNode => {
    const g = queues.get(path)!;
    return {
      name: path.split('/').pop()!,
      path,
      total: totals.get(path) ?? 0,
      preset: limitOf(path).p.name,
      new: g.news.length,
      learn: g.learn.length + g.interday.length,
      due: g.due.length,
      children: (childrenOf.get(path) ?? []).map(node),
    };
  };
  return { tree: (childrenOf.get('') ?? []).map(node), queues };
}

/** Applies the limits of the decks above `deck` when its preset says limits start from the top. */
function capFromTop(input: QueueInput, deck: string, g: Gathered): Gathered {
  const { settings } = input;
  if (!deck || !presetFor(settings, deck).limitsStartFromTop) return g;
  const done = todaysWork(input.reviews, dayStart(input.now, settings.dayStartHour));
  const deckOfCard = new Map(input.cards.map((c) => [c.id, c.deck]));
  let n = g.news.length;
  let r = g.due.length + g.interday.length;
  for (let d = deck; d.includes('/'); ) {
    d = d.slice(0, d.lastIndexOf('/'));
    const p = presetFor(settings, d);
    let dn = 0;
    let dr = 0;
    for (const id of done.introduced) if (inDeck(deckOfCard.get(id) ?? '', d)) dn++;
    for (const id of done.reviewed) if (inDeck(deckOfCard.get(id) ?? '', d)) dr++;
    n = Math.min(n, Math.max(0, p.newPerDay - dn));
    r = Math.min(r, Math.max(0, p.reviewsPerDay - dr));
  }
  const interday = g.interday.slice(0, r);
  return { ...g, interday, due: g.due.slice(0, Math.max(0, r - interday.length)), news: g.news.slice(0, n) };
}

function queueFor(input: QueueInput, deck: string): Gathered {
  const g = buildQueues(input).queues.get(deck);
  if (!g) return { learn: [], interday: [], due: [], news: [] };
  return capFromTop(input, deck, g);
}

const countsOf = (g: Gathered): DeckCounts => ({ new: g.news.length, learn: g.learn.length + g.interday.length, due: g.due.length });

/** Counts for a deck (and its subdecks), after daily limits. */
export function deckCounts(input: QueueInput, deck: string): DeckCounts {
  return countsOf(queueFor(input, deck));
}

/** The deck tree with counts. */
export function deckTree(input: QueueInput): DeckNode[] {
  return buildQueues(input).tree;
}

/**
 * The next card to study in `deck` (`''` = everything): learning cards that are due, then
 * reviews, interday learning and new cards mixed as the deck's preset says, then learning
 * cards due within the learn-ahead window. Returns the card with the deck's counts.
 */
export function nextStudy(input: QueueInput, deck: string, skip: Set<string> = new Set()): { card: CardRecord | null; counts: DeckCounts } {
  const { states, settings, now } = input;
  const g = queueFor(input, deck);
  const counts = countsOf(g);
  const p = presetFor(settings, deck);
  const due = (c: CardRecord) => states.get(c.id)?.fsrs.due.getTime() ?? 0;
  const ok = (c: CardRecord) => !skip.has(c.id);
  const learning = g.learn.filter(ok).sort((a, b) => due(a) - due(b));
  const learnNow = learning.find((c) => due(c) <= now);
  if (learnNow) return { card: learnNow, counts };

  const reviews = g.due.filter(ok);
  const interday = g.interday.filter(ok);
  const news = g.news.filter(ok);
  let reviewSide: CardRecord[];
  if (p.interdayMix === 'before') reviewSide = [...interday, ...reviews];
  else if (p.interdayMix === 'after') reviewSide = [...reviews, ...interday];
  else {
    // Spread interday learning cards evenly through the reviews.
    reviewSide = [];
    const every = interday.length ? Math.max(1, Math.round((reviews.length + interday.length) / interday.length)) : Infinity;
    let i = 0;
    let j = 0;
    while (i < reviews.length || j < interday.length) {
      if (j < interday.length && (i >= reviews.length || (reviewSide.length + 1) % every === 0)) reviewSide.push(interday[j++]);
      else reviewSide.push(reviews[i++]);
    }
  }
  const nextReview = reviewSide[0];
  const nextNew = news[0];
  let pick: CardRecord | undefined;
  if (!nextReview || !nextNew) pick = nextReview ?? nextNew;
  else if (p.newMix === 'before') pick = nextNew;
  else if (p.newMix === 'after') pick = nextReview;
  else {
    // Keep the share of new cards done today level with the share of reviews done.
    const done = todaysWork(input.reviews, dayStart(now, settings.dayStartHour));
    const here = new Set(input.cards.filter((c) => inDeck(c.deck, deck)).map((c) => c.id));
    let nDone = 0;
    let rDone = 0;
    for (const id of done.introduced) if (here.has(id)) nDone++;
    for (const id of done.reviewed) if (here.has(id)) rDone++;
    pick = nDone / (nDone + news.length) < rDone / (rDone + reviewSide.length) ? nextNew : nextReview;
  }
  if (pick) return { card: pick, counts };
  return { card: learning.find((c) => due(c) <= now + settings.learnAheadMins * 60000) ?? null, counts };
}

/** The next card only. */
export function nextCard(input: QueueInput, deck: string, skip: Set<string> = new Set()): CardRecord | null {
  return nextStudy(input, deck, skip).card;
}

// ---------- browser and custom study ----------

/** One row of the cards browser. */
export interface CardRow {
  id: string;
  notePath: string;
  noteTitle: string;
  line: number;
  deck: string;
  kind: CardRecord['kind'];
  ord: number;
  front: string;
  back: string;
  state: CardStateName;
  /** Epoch ms, or null for new cards. */
  due: number | null;
  /** Days. */
  interval: number;
  reps: number;
  lapses: number;
  stability: number | null;
  difficulty: number | null;
  retrievability: number | null;
  flag: FlagNumber;
  suspended: boolean;
  buried: boolean;
  leech: boolean;
  marked: boolean;
  added: number;
  introduced: number | null;
  pos: number | null;
}

export type CustomStudy =
  | { kind: 'more-new' | 'more-review'; deck: string; n: number }
  | { kind: 'forgotten'; deck: string; days: number }
  | { kind: 'ahead'; deck: string; days: number }
  | { kind: 'preview-new'; deck: string; days: number }
  | { kind: 'tags'; deck: string; tags: string[]; state: 'new' | 'due' | 'all' };

/** The search a custom study choice turns into, or null for the limit increases. */
export function customStudySearch(c: CustomStudy): { name: string; search: string; reschedule: boolean; order: SessionOrder } | null {
  const deck = c.deck ? `deck:"${c.deck}" ` : '';
  switch (c.kind) {
    case 'forgotten':
      return { name: 'Forgotten cards', search: `${deck}rated:${c.days}:1`, reschedule: false, order: 'random' };
    case 'ahead':
      return { name: 'Review ahead', search: `${deck}prop:due<=${c.days} prop:due>0 -is:suspended`, reschedule: true, order: 'due' };
    case 'preview-new':
      return { name: 'Preview new cards', search: `${deck}is:new added:${c.days}`, reschedule: false, order: 'added' };
    case 'tags': {
      const tags = c.tags.length ? `(${c.tags.map((t) => `tag:${t.replace(/^#/, '')}`).join(' OR ')}) ` : '';
      const state = c.state === 'new' ? 'is:new ' : c.state === 'due' ? 'is:due ' : '';
      return { name: 'Custom study', search: `${deck}${tags}${state}-is:suspended`.trim(), reschedule: true, order: 'random' };
    }
    default:
      return null;
  }
}
