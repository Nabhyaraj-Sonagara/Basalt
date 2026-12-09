// The flashcard store for an open hive. Node only.
//
// Cards come from notes (cards.ts). History is an append-only log of events, one JSON object
// per line, in `.basalt/review/log/<device>/<yyyy-mm>.jsonl`. Each device only ever appends to
// its own files, so file-level sync never produces a conflict, and replay merges everything.
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { appendCards, hashText, isCardNote, newCardBlockId, normalizeDeck, parseCards, writeCardId, type CardRecord } from './cards';
import { builtinCardType, BUILTIN_CARD_TYPES, cardTypeNameOf, parseCardType, type CardType } from './card-types';
import { CONFIG_DIR, type Hive, type HiveEvent } from './hive';
import { setFrontmatter } from './properties';
import {
  DEFAULT_REVIEW_SETTINGS,
  addDays,
  applyTracked,
  customStudySearch,
  dayStart,
  deckTree,
  newCardState,
  nextDayStart,
  nextStudy,
  presetFor,
  previewAnswers,
  replay,
  retrievability,
  stateName,
  type CardInfo,
  type CardRow,
  type CardState,
  type CustomStudy,
  type DayLoad,
  type DeckNode,
  type FlagNumber,
  type HistoryItem,
  type QueueInput,
  type ReviewEntry,
  type ReviewEvent,
  type ReviewRating,
  type ReviewSettings,
  type SessionOrder,
  type StudyCard,
  type StudySession,
  type StudyStep,
} from './review';
import { reviewStats, type ReviewStats, type StatsRange } from './review-stats';
import { evaluateFsrs, optimizeFsrs, reviewSequences, simulateFsrs, simulatorHabits, type FsrsMetrics, type OptimizeResult, type SimResult, type SimulateInput } from './fsrs-tools';
import { matchesQuery, parseQuery, type SearchDoc } from './search';

export const REVIEW_LOG_DIR = 'review/log';

const safeDevice = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'device';

type EventBody = Record<string, unknown> & { k: ReviewEvent['k']; card: string };

/** Live state of a study session (only in memory). */
interface SessionRun {
  cards: string[];
  seen: Set<string>;
  /** Preview mode: when each card comes back (or Infinity when done). */
  preview: Map<string, number>;
}

export class ReviewStore extends EventEmitter {
  private byNote = new Map<string, CardRecord[]>();
  private events: ReviewEvent[] = [];
  private undone = new Set<string>();
  states = new Map<string, CardState>();
  reviews: ReviewEntry[] = [];
  /** Review cards due per study day, for the load balancer. */
  dayLoad: DayLoad = new Map();
  private seq = 0;
  /** Actions this session can undo, newest last. One answer can log several events. */
  private undoStack: ReviewEvent[][] = [];
  private runs = new Map<string, SessionRun>();
  /** Provisional card id → the stable id it was given at first review. */
  private aliases = new Map<string, string>();
  /** Card types defined by notes in `Card types/`, by lower-case name. */
  private types = new Map<string, CardType>();
  private readonly device: string;
  private onChange = (e: HiveEvent) => this.handleChange(e);

  constructor(
    readonly hive: Hive,
    deviceId: string,
    private clock: () => number = Date.now,
  ) {
    super();
    this.device = safeDevice(deviceId);
  }

  get settings(): ReviewSettings {
    return { ...DEFAULT_REVIEW_SETTINGS, ...(this.hive.settings.review ?? {}) };
  }

  async load(): Promise<void> {
    this.reparseAll();
    await this.reloadLogs();
    this.hive.on('change', this.onChange);
  }

  close(): void {
    this.hive.off('change', this.onChange);
  }

  /** Re-reads every device's log (after a sync, for example) and replays it. */
  async reloadLogs(): Promise<void> {
    const dir = join(this.hive.root, CONFIG_DIR, REVIEW_LOG_DIR);
    const events: ReviewEvent[] = [];
    const devices = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const d of devices) {
      if (!d.isDirectory()) continue;
      const files = await fs.readdir(join(dir, d.name)).catch(() => [] as string[]);
      for (const f of files.filter((x) => x.endsWith('.jsonl'))) {
        const text = await fs.readFile(join(dir, d.name, f), 'utf8').catch(() => '');
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line) as ReviewEvent;
            if (ev && ev.v === 1 && typeof ev.id === 'string' && typeof ev.t === 'number' && typeof ev.card === 'string') events.push(ev);
          } catch {
            /* a partly written line: skip it */
          }
        }
      }
    }
    this.events = events;
    this.replayAll();
    this.emit('change');
  }

  /** Replays the whole log with the current settings. */
  replayAll(): void {
    const decks = new Map(this.cards().map((c) => [c.id, c.deck]));
    const r = replay(this.events, this.settings, (id) => decks.get(id));
    this.states = r.states;
    this.reviews = r.reviews;
    this.dayLoad = r.load;
    this.undone = new Set(this.events.filter((e) => e.k === 'undo').map((e) => (e as { of: string }).of));
  }

  cards(): CardRecord[] {
    return [...this.byNote.values()].flat();
  }

  /** The card's current id: provisional ids given a block id since keep working. */
  resolveId(id: string): string {
    return this.aliases.get(id) ?? id;
  }

  card(id: string): CardRecord | undefined {
    id = this.resolveId(id);
    for (const list of this.byNote.values()) {
      const c = list.find((x) => x.id === id);
      if (c) return c;
    }
    return undefined;
  }

  private input(now = this.clock(), cards = this.cards()): QueueInput {
    return { cards, states: this.states, reviews: this.reviews, settings: this.settings, now, added: (c) => this.added(c) };
  }

  /** When a card's note was created: its `created` property, else when it last changed. */
  added(card: CardRecord): number {
    const note = this.hive.notes.get(card.notePath);
    const fm = note?.frontmatter.created ?? note?.frontmatter.date;
    const t = fm instanceof Date ? fm.getTime() : typeof fm === 'string' || typeof fm === 'number' ? new Date(fm).getTime() : NaN;
    return Number.isFinite(t) ? t : (note?.mtime ?? 0);
  }

  marked(card: CardRecord): boolean {
    return !!this.hive.notes.get(card.notePath)?.tags.some((t) => t.toLowerCase() === 'marked');
  }

  decks(now = this.clock()): DeckNode[] {
    return deckTree(this.input(now));
  }

  counts(deck: string, now = this.clock()) {
    return nextStudy(this.input(now), deck).counts;
  }

  study(id: string, now = this.clock()): StudyCard | null {
    const card = this.card(id);
    if (!card) return null;
    const s = this.states.get(card.id);
    const p = presetFor(this.settings, card.deck);
    return {
      card,
      state: s ? stateName(s.fsrs.state) : 'new',
      next: previewAnswers(s, now, p, { id: card.id, hour: this.settings.dayStartHour, load: this.dayLoad }),
      reps: s?.fsrs.reps ?? 0,
      lapses: s?.fsrs.lapses ?? 0,
      retrievability: retrievability(s, now, p),
      flag: s?.flag ?? 0,
      marked: this.marked(card),
      maxAnswerSecs: p.maxAnswerSecs,
      showTimer: p.showTimer,
      autoplay: p.autoplay,
      replayQuestion: p.replayQuestion,
      autoAdvance: { question: p.autoAdvanceQuestionSecs ?? 0, answer: p.autoAdvanceAnswerSecs ?? 0, action: p.autoAdvanceAction ?? 'bury' },
      face: this.face(card),
    };
  }

  private face(card: CardRecord): StudyCard['face'] {
    if (!card.template) return undefined;
    const type = this.cardType(card.template.type);
    const tm = type?.templates[card.template.cloze ? 0 : card.template.ord];
    if (!type || !tm) return undefined;
    return { front: tm.front, back: tm.back, css: type.css, tags: this.hive.notes.get(card.notePath)?.tags ?? [] };
  }

  /** The next card to study in `deck` (`''` for all decks), with the remaining counts. */
  next(deck: string, now = this.clock(), skip: string[] = []): StudyStep {
    const { card, counts } = nextStudy(this.input(now), deck, new Set(skip));
    return { card: card ? this.study(card.id, now) : null, counts, canUndo: this.canUndo };
  }

  /**
   * Records an answer. A card answered for the first time gets its block id written into the
   * note. Siblings are buried and leeches handled as the deck's preset says.
   */
  async answer(id: string, rating: ReviewRating, ms?: number, now = this.clock(), due?: number): Promise<string> {
    const stable = await this.ensureStable(id);
    const card = this.card(stable);
    const p = presetFor(this.settings, card?.deck ?? '');
    const cap = Math.max(1, p.maxAnswerSecs) * 1000;
    const bodies: EventBody[] = [
      {
        k: 'review',
        card: stable,
        r: rating,
        ...(ms ? { ms: Math.round(Math.min(ms, cap)) } : {}),
        ...(due != null && Number.isFinite(due) && due > now ? { due: Math.round(due) } : {}),
      },
    ];
    if (card && (p.buryNew || p.buryReview || p.buryInterday)) {
      const end = nextDayStart(now, this.settings.dayStartHour);
      for (const sib of this.cards()) {
        if (sib.key !== card.key || sib.id === card.id) continue;
        const s = this.states.get(sib.id);
        const st = s ? stateName(s.fsrs.state) : 'new';
        if (s?.suspended || (s?.buriedUntil ?? 0) > now) continue;
        const dueToday = !!s && s.fsrs.due.getTime() < end;
        const interday = st === 'learning' || st === 'relearning' ? dueToday && (s!.fsrs.due.getTime() - (s!.fsrs.last_review?.getTime() ?? 0)) >= 86400000 : false;
        if ((st === 'new' && p.buryNew) || (st === 'review' && dueToday && p.buryReview) || (interday && p.buryInterday)) {
          bodies.push({ k: 'bury', card: sib.id });
        }
      }
    }
    const [review] = await this.recordMany(bodies, now, true);
    const entry = this.reviews.findLast((r) => r.card === stable && r.t === review.t);
    if (entry?.leech && card) {
      await this.setTag([card.notePath], 'leech', true);
      if (p.leechAction === 'suspend') {
        // Part of the same undo step as the answer.
        const [ev] = await this.recordMany([{ k: 'suspend', card: stable }], now, false);
        this.undoStack.at(-1)?.push(ev);
      }
      this.emit('leech', stable);
    }
    return stable;
  }

  async bury(id: string | string[], now = this.clock()): Promise<void> {
    await this.recordMany(await this.bodies(id, (card) => ({ k: 'bury', card })), now, true);
  }

  async unbury(id: string | string[], now = this.clock()): Promise<void> {
    await this.recordMany(this.ids(id).map((card) => ({ k: 'unbury', card })), now, true);
  }

  async suspend(id: string | string[], now = this.clock()): Promise<void> {
    await this.recordMany(await this.bodies(id, (card) => ({ k: 'suspend', card })), now, true);
  }

  async unsuspend(id: string | string[], now = this.clock()): Promise<void> {
    await this.recordMany(this.ids(id).map((card) => ({ k: 'unsuspend', card })), now, true);
  }

  async flag(id: string | string[], f: FlagNumber, now = this.clock()): Promise<void> {
    await this.recordMany(await this.bodies(id, (card) => ({ k: 'flag', card, f })), now, true);
  }

  /**
   * Set due date. `spec` is days from today: `0` (today), `3`, a range `1-7` (spread across it),
   * with `!` at the end to also make that the card's interval.
   */
  async setDue(id: string | string[], spec: string, now = this.clock()): Promise<void> {
    const m = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*(!)?\s*$/.exec(spec);
    if (!m) throw new Error('Enter days from today, like 0, 3, 1-7 or 7!');
    const lo = Number(m[1]);
    const hi = m[2] != null ? Math.max(lo, Number(m[2])) : lo;
    const today = dayStart(now, this.settings.dayStartHour);
    await this.recordMany(
      await this.bodies(id, (card) => {
        const days = lo + (hi > lo ? parseInt(hashText(`${card}:${now}`), 36) % (hi - lo + 1) : 0);
        return { k: 'due', card, at: days === 0 ? now : addDays(today, days), ...(m[3] ? { ivl: days } : {}) };
      }),
      now,
      true,
    );
  }

  /** Reset cards to new. `counts` also clears their review and lapse counts. */
  async forget(id: string | string[], counts = false, now = this.clock()): Promise<void> {
    await this.recordMany(await this.bodies(id, (card) => ({ k: 'forget', card, ...(counts ? { counts: true } : {}) })), now, true);
  }

  /** New cards at positions start, start+step, … in the given order (lower is studied first). */
  async reposition(ids: string[], start = 0, step = 1, now = this.clock()): Promise<void> {
    let i = 0;
    await this.recordMany(await this.bodies(ids, (card) => ({ k: 'reposition', card, pos: start + step * i++ })), now, true);
  }

  /**
   * Adds card lines to a note under `## Flashcards`, tagging it `cards` if it isn't read for cards yet.
   * Lines that aren't cards are refused. Resolves with the number of cards the note now has.
   */
  async addCards(path: string, lines: string[]): Promise<number> {
    // A fenced block (an image occlusion) stays as it is; other cards go on one line each.
    const clean = lines.map((l) => (/^(`{3,}|~{3,})/.test(l.trim()) ? l.trim() : l.replace(/\s*\n\s*/g, ' ').trim())).filter(Boolean);
    if (!clean.length) throw new Error('No cards to add.');
    for (const l of clean) {
      if (!parseCards(l, path).length) throw new Error(`Not a card: “${l}”. Write “Question :: Answer”, “Term ::: Meaning” or a cloze like {{c1::word}}.`);
    }
    if (!this.hive.exists(path)) throw new Error(`No note at ${path}.`);
    const note = this.hive.notes.get(path);
    const text = await this.hive.read(path);
    await this.hive.write(path, appendCards(text, clean, !!note && isCardNote(note, this.settings.scope)));
    this.reparse(path);
    this.emit('change');
    return this.byNote.get(path)?.length ?? 0;
  }

  /** Toggles the `marked` tag on the cards' notes: on for all unless all are already marked. */
  async mark(ids: string[]): Promise<boolean> {
    const cards = ids.map((i) => this.card(i)).filter((c): c is CardRecord => !!c);
    const on = !cards.every((c) => this.marked(c));
    await this.setTag([...new Set(cards.map((c) => c.notePath))], 'marked', on);
    return on;
  }

  /** Moves the cards' notes to `deck` (by their `deck:` property). Every card in those notes moves. */
  async changeDeck(ids: string[], deck: string): Promise<number> {
    const notes = new Set(ids.map((i) => this.card(i)?.notePath).filter((p): p is string => !!p));
    for (const path of notes) await this.hive.setProperties(path, { deck: normalizeDeck(deck).replace(/\//g, '::') });
    return notes.size;
  }

  /** Adds or removes a tag on notes, in their properties (and removes inline `#tag` too). */
  async setTag(paths: string[], tag: string, on: boolean): Promise<void> {
    for (const path of paths) {
      const note = this.hive.notes.get(path);
      const text = this.hive.text(path);
      if (!note || text === undefined) continue;
      const has = note.tags.some((t) => t.toLowerCase() === tag);
      if (on === has) continue;
      const fmTags = note.frontmatter.tags;
      const list = Array.isArray(fmTags) ? fmTags.map(String) : typeof fmTags === 'string' ? fmTags.split(/[\s,]+/).filter(Boolean) : [];
      let next: string;
      if (on) next = setFrontmatter(text, { tags: [...list, tag] });
      else {
        const rest = list.filter((t) => t.replace(/^#/, '').toLowerCase() !== tag);
        next = setFrontmatter(text, { tags: rest.length ? rest : undefined });
        next = next.replace(new RegExp(`(^|\\s)#${tag}(?![\\w/-])`, 'gi'), '$1').replace(/[ \t]+$/gm, '');
      }
      await this.hive.write(path, next);
    }
  }

  /** Undoes the most recent answer or action from this session. Returns the card it applied to. */
  async undo(now = this.clock()): Promise<string | null> {
    const last = this.undoStack.pop();
    if (!last?.length) return null;
    await this.recordMany(
      last.map((ev) => ({ k: 'undo', card: ev.card, of: ev.id })),
      now,
      false,
    );
    for (const run of this.runs.values()) run.seen.delete(last[0].card);
    return last[0].card;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** Every review of a card, and manual changes, oldest first. */
  history(id: string): HistoryItem[] {
    id = this.resolveId(id);
    const manual: HistoryItem[] = [];
    for (const ev of this.events) {
      if (ev.card !== id || this.undone.has(ev.id)) continue;
      if (ev.k === 'due' || ev.k === 'forget' || ev.k === 'reposition') manual.push({ card: id, t: ev.t, manual: ev.k });
    }
    return [...this.reviews.filter((r) => r.card === id), ...manual].sort((a, b) => a.t - b.t);
  }

  cardInfo(id: string, now = this.clock()): CardInfo | null {
    const card = this.card(id);
    if (!card) return null;
    const s = this.states.get(card.id);
    const p = presetFor(this.settings, card.deck);
    const isNew = !s || s.fsrs.state === 0;
    return {
      card,
      state: s ? stateName(s.fsrs.state) : 'new',
      due: isNew ? null : s!.fsrs.due.getTime(),
      interval: s?.fsrs.scheduled_days ?? 0,
      stability: isNew ? null : s!.fsrs.stability,
      difficulty: isNew ? null : s!.fsrs.difficulty,
      retrievability: retrievability(s, now, p),
      reps: s?.fsrs.reps ?? 0,
      lapses: s?.fsrs.lapses ?? 0,
      introduced: s?.introduced,
      lastReview: s?.fsrs.last_review?.getTime(),
      flag: s?.flag ?? 0,
      suspended: !!s?.suspended,
      buried: (s?.buriedUntil ?? 0) > now,
      leech: !!s?.leech,
      marked: this.marked(card),
      pos: s?.pos,
      preset: p.name,
      history: this.history(card.id),
    };
  }

  // ---------- search and the browser ----------

  row(card: CardRecord, now = this.clock()): CardRow {
    const s = this.states.get(card.id);
    const isNew = !s || s.fsrs.state === 0;
    return {
      id: card.id,
      notePath: card.notePath,
      noteTitle: this.hive.notes.get(card.notePath)?.title ?? card.notePath,
      line: card.line,
      deck: card.deck,
      kind: card.kind,
      ord: card.ord,
      front: card.front,
      back: card.back,
      state: s ? stateName(s.fsrs.state) : 'new',
      due: isNew ? null : s!.fsrs.due.getTime(),
      interval: isNew ? 0 : s!.fsrs.scheduled_days,
      reps: s?.fsrs.reps ?? 0,
      lapses: s?.fsrs.lapses ?? 0,
      stability: isNew ? null : s!.fsrs.stability,
      difficulty: isNew ? null : s!.fsrs.difficulty,
      retrievability: retrievability(s, now, presetFor(this.settings, card.deck)),
      flag: s?.flag ?? 0,
      suspended: !!s?.suspended,
      buried: (s?.buriedUntil ?? 0) > now,
      leech: !!s?.leech,
      marked: this.marked(card),
      added: this.added(card),
      introduced: s?.introduced ?? null,
      pos: s?.pos ?? null,
    };
  }

  /** Cards matching a search (empty = all), in note order. */
  search(query: string, now = this.clock()): CardRecord[] {
    const q = query.trim();
    const cards = this.cards().sort((a, b) => a.notePath.localeCompare(b.notePath) || a.line - b.line || a.ord - b.ord);
    if (!q) return cards;
    const ast = parseQuery(q);
    if (ast.t === 'all') return cards;
    const answers = new Map<string, { t: number; r: number }[]>();
    for (const r of this.reviews) (answers.get(r.card) ?? answers.set(r.card, []).get(r.card)!).push({ t: r.t, r: r.r });
    return cards.filter((c) => {
      const note = this.hive.notes.get(c.notePath);
      if (!note) return false;
      const row = this.row(c, now);
      const doc: SearchDoc = {
        path: c.notePath,
        title: note.title,
        text: `${c.front}\n${c.back}`,
        meta: note,
        card: {
          deck: c.deck,
          kind: c.kind,
          ord: c.ord,
          type: c.template?.type,
          template: c.template?.name,
          edited: note.mtime,
          state: row.state,
          due: row.due,
          ivl: row.interval,
          reps: row.reps,
          lapses: row.lapses,
          s: row.stability,
          d: row.difficulty,
          r: row.retrievability,
          pos: row.pos,
          flag: row.flag,
          suspended: row.suspended,
          buried: row.buried,
          leech: row.leech,
          added: row.added,
          introduced: row.introduced,
          answers: answers.get(c.id) ?? [],
          now,
          dayStartHour: this.settings.dayStartHour,
        },
      };
      return matchesQuery(doc, ast);
    });
  }

  rows(query: string, now = this.clock()): CardRow[] {
    return this.search(query, now).map((c) => this.row(c, now));
  }

  // ---------- stats ----------

  stats(opts: { deck?: string; search?: string; range?: StatsRange } = {}, now = this.clock()): ReviewStats {
    let cards = opts.search?.trim() ? this.search(opts.search, now) : this.cards();
    if (opts.deck) cards = cards.filter((c) => c.deck === opts.deck || c.deck.startsWith(`${opts.deck}/`));
    return reviewStats({
      cards,
      states: this.states,
      reviews: this.reviews,
      now,
      dayStartHour: this.settings.dayStartHour,
      presetOf: (c) => presetFor(this.settings, c.deck),
      range: opts.range ?? 'year',
    });
  }

  // ---------- FSRS parameters ----------

  /** Ids of cards whose deck uses the preset. */
  private presetCards(presetId: string): Set<string> {
    const settings = this.settings;
    return new Set(this.cards().filter((c) => presetFor(settings, c.deck).id === presetId).map((c) => c.id));
  }

  private presetById(presetId: string) {
    const settings = this.settings;
    if (presetId === 'default') return presetFor({ ...settings, deckPresets: {} }, '');
    const p = settings.presets.find((x) => x.id === presetId);
    if (!p) throw new Error('That preset no longer exists.');
    return presetFor({ ...settings, deckPresets: { __: p.id } }, '__');
  }

  /** How well a preset's parameters predict its decks' reviews. */
  evaluatePreset(presetId: string): FsrsMetrics {
    const p = this.presetById(presetId);
    const seqs = reviewSequences(this.reviews, this.settings.dayStartHour, { from: p.optimizeFrom || undefined, cards: this.presetCards(presetId) });
    return evaluateFsrs(seqs, p.weights?.length ? p.weights : undefined);
  }

  /**
   * Fits FSRS parameters to the reviews of the decks that use a preset (or every preset) and saves
   * them when they predict better. The log is replayed with the new parameters.
   */
  async optimize(presetId: string | 'all', tick?: (done: number) => Promise<void> | void): Promise<{ preset: string; name: string; result?: OptimizeResult; error?: string }[]> {
    const ids = presetId === 'all' ? ['default', ...this.settings.presets.map((p) => p.id)] : [presetId];
    const out: { preset: string; name: string; result?: OptimizeResult; error?: string }[] = [];
    for (const [k, id] of ids.entries()) {
      const p = this.presetById(id);
      const seqs = reviewSequences(this.reviews, this.settings.dayStartHour, { from: p.optimizeFrom || undefined, cards: this.presetCards(id) });
      try {
        const result = await optimizeFsrs(seqs, { current: p.weights, tick: (d) => tick?.((k + d) / ids.length) });
        out.push({ preset: id, name: p.name, result });
      } catch (e) {
        out.push({ preset: id, name: p.name, error: (e as Error).message });
      }
    }
    const changed = out.filter((o) => o.result?.changed);
    if (changed.length) {
      const settings = this.settings;
      const fitted = new Map(changed.map((o) => [o.preset, o.result!.weights]));
      await this.hive.saveSettings({
        review: {
          ...settings,
          ...(fitted.has('default') ? { weights: fitted.get('default')! } : {}),
          presets: settings.presets.map((p) => (fitted.has(p.id) ? { ...p, weights: fitted.get(p.id)! } : p)),
        },
      });
      this.replayAll();
      this.emit('change');
    }
    return out;
  }

  /** Simulates the next days of study for a deck, with the preset's options or the ones given. */
  simulate(deck: string, overrides: Partial<Pick<SimulateInput, 'days' | 'newPerDay' | 'reviewsPerDay' | 'retention'>> = {}, now = this.clock()): SimResult {
    const settings = this.settings;
    const p = presetFor(settings, deck);
    const cards = this.cards().filter((c) => !deck || c.deck === deck || c.deck.startsWith(`${deck}/`));
    const existing: SimulateInput['existing'] = [];
    let fresh = 0;
    for (const c of cards) {
      const s = this.states.get(c.id);
      if (s?.suspended) continue;
      if (!s || s.fsrs.state === 0) fresh++;
      else if (s.fsrs.last_review) existing.push({ s: s.fsrs.stability, d: s.fsrs.difficulty, last: s.fsrs.last_review.getTime(), due: s.fsrs.due.getTime() });
    }
    const ids = new Set(cards.map((c) => c.id));
    return simulateFsrs({
      weights: p.weights,
      retention: overrides.retention ?? p.retention,
      maxInterval: p.maxInterval,
      days: Math.max(1, Math.min(3650, overrides.days ?? 365)),
      newPerDay: overrides.newPerDay ?? p.newPerDay,
      reviewsPerDay: overrides.reviewsPerDay ?? p.reviewsPerDay,
      newCards: fresh,
      existing,
      now,
      dayStartHour: settings.dayStartHour,
      ...simulatorHabits(this.reviews.filter((r) => ids.has(r.card))),
    });
  }

  // ---------- study sessions ----------

  sessions(): StudySession[] {
    return this.settings.sessions ?? [];
  }

  async saveSession(session: StudySession): Promise<StudySession> {
    const list = this.sessions().filter((s) => s.id !== session.id);
    const s = { ...session, limit: Math.max(1, Math.min(9999, Math.round(session.limit || 100))) };
    await this.hive.saveSettings({ review: { ...this.settings, sessions: [...list, s] } });
    this.runs.delete(s.id);
    this.emit('change');
    return s;
  }

  async deleteSession(id: string): Promise<void> {
    await this.hive.saveSettings({ review: { ...this.settings, sessions: this.sessions().filter((s) => s.id !== id) } });
    this.runs.delete(id);
    this.emit('change');
  }

  /** Builds (or rebuilds) a session's cards from its searches. */
  rebuildSession(id: string, now = this.clock()): number {
    const s = this.sessions().find((x) => x.id === id);
    if (!s) throw new Error('That study session no longer exists.');
    const pick = (search: string, limit: number, order: SessionOrder, taken: Set<string>) => {
      const found = this.search(search, now).filter((c) => {
        const st = this.states.get(c.id);
        return !taken.has(c.id) && !st?.suspended && !((st?.buriedUntil ?? 0) > now);
      });
      return this.orderCards(found, order, now).slice(0, limit);
    };
    const first = pick(s.search, s.limit, s.order, new Set());
    const taken = new Set(first.map((c) => c.id));
    const second = s.second?.search.trim() ? pick(s.second.search, s.second.limit, s.second.order, taken) : [];
    const run: SessionRun = { cards: [...first, ...second].map((c) => c.id), seen: new Set(), preview: new Map() };
    this.runs.set(id, run);
    return run.cards.length;
  }

  private orderCards(cards: CardRecord[], order: SessionOrder, now: number): CardRecord[] {
    const st = (c: CardRecord) => this.states.get(c.id);
    const day = Math.round(dayStart(now, this.settings.dayStartHour) / 86400000);
    const key = (c: CardRecord) => hashText(`${c.id}:${day}`);
    const out = [...cards];
    switch (order) {
      case 'due':
        return out.sort((a, b) => (st(a)?.fsrs.due.getTime() ?? Infinity) - (st(b)?.fsrs.due.getTime() ?? Infinity));
      case 'added':
        return out.sort((a, b) => this.added(a) - this.added(b) || a.line - b.line);
      case 'retrievability': {
        const r = new Map(out.map((c) => [c.id, retrievability(st(c), now, presetFor(this.settings, c.deck)) ?? 2]));
        return out.sort((a, b) => r.get(a.id)! - r.get(b.id)!);
      }
      case 'interval-asc':
        return out.sort((a, b) => (st(a)?.fsrs.scheduled_days ?? 0) - (st(b)?.fsrs.scheduled_days ?? 0));
      case 'interval-desc':
        return out.sort((a, b) => (st(b)?.fsrs.scheduled_days ?? 0) - (st(a)?.fsrs.scheduled_days ?? 0));
      case 'lapses':
        return out.sort((a, b) => (st(b)?.fsrs.lapses ?? 0) - (st(a)?.fsrs.lapses ?? 0));
      case 'reviews':
        return out.sort((a, b) => (st(b)?.fsrs.reps ?? 0) - (st(a)?.fsrs.reps ?? 0));
      default:
        return out.sort((a, b) => key(a).localeCompare(key(b)));
    }
  }

  /** The next card in a study session. */
  sessionNext(id: string, now = this.clock(), skip: string[] = []): StudyStep {
    if (!this.runs.has(id)) this.rebuildSession(id, now);
    const run = this.runs.get(id)!;
    const s = this.sessions().find((x) => x.id === id);
    const skipSet = new Set(skip);
    const live = run.cards.filter((c) => this.card(c));
    let pick: string | undefined;
    let fresh = 0;
    let learn = 0;
    let due = 0;
    const learnAhead = now + this.settings.learnAheadMins * 60000;
    for (const c of live) {
      const st = this.states.get(c);
      const back = run.preview.get(c);
      let ready: number | null;
      if (s?.reschedule === false) ready = back == null ? now : back === Infinity ? null : back;
      else if (!run.seen.has(c)) ready = now;
      else {
        const name = st ? stateName(st.fsrs.state) : 'new';
        ready = name === 'learning' || name === 'relearning' ? st!.fsrs.due.getTime() : null;
      }
      if (ready == null) continue;
      if (st?.suspended) continue;
      const name = st ? stateName(st.fsrs.state) : 'new';
      if (run.seen.has(c) || back != null) learn++;
      else if (name === 'new') fresh++;
      else due++;
      if (!pick && !skipSet.has(c) && ready <= now) pick = c;
    }
    if (!pick) {
      // Learn ahead within the window, soonest first.
      const waiting = live
        .filter((c) => !skipSet.has(c))
        .map((c) => ({ c, at: s?.reschedule === false ? (run.preview.get(c) ?? Infinity) : run.seen.has(c) ? (this.states.get(c)?.fsrs.due.getTime() ?? Infinity) : Infinity }))
        .filter((x) => x.at <= learnAhead && x.at !== Infinity)
        .sort((a, b) => a.at - b.at);
      pick = waiting[0]?.c;
    }
    const card = pick ? this.study(pick, now) : null;
    if (card && s?.reschedule === false) {
      // Preview mode shows the preview delays on the buttons.
      const secs = s.previewSecs ?? [60, 600, 0];
      card.next = { 1: now + secs[0] * 1000, 2: now + secs[1] * 1000, 3: secs[2] ? now + secs[2] * 1000 : 0, 4: 0 };
    }
    return { card, counts: { new: fresh, learn, due }, canUndo: this.canUndo };
  }

  /** Answers a card in a session: logged as usual, or only remembered in preview mode. */
  async sessionAnswer(id: string, cardId: string, rating: ReviewRating, ms?: number, now = this.clock(), due?: number): Promise<string> {
    const s = this.sessions().find((x) => x.id === id);
    if (!this.runs.has(id)) this.rebuildSession(id, now);
    const run = this.runs.get(id)!;
    if (s?.reschedule === false) {
      const secs = s.previewSecs ?? [60, 600, 0];
      const wait = rating === 4 ? 0 : secs[rating - 1];
      run.preview.set(cardId, wait ? now + wait * 1000 : Infinity);
      this.emit('change');
      return cardId;
    }
    const stable = await this.answer(cardId, rating, ms, now, due);
    run.seen.add(stable);
    return stable;
  }

  /** Custom study: raises today's limits, or saves a session from a ready-made search. */
  async customStudy(c: CustomStudy, now = this.clock()): Promise<StudySession | null> {
    if (c.kind === 'more-new' || c.kind === 'more-review') {
      const day = dayStart(now, this.settings.dayStartHour);
      const extend = (this.settings.extend ?? []).filter((e) => e.day === day);
      extend.push({ day, deck: c.deck, new: c.kind === 'more-new' ? c.n : 0, review: c.kind === 'more-review' ? c.n : 0 });
      await this.hive.saveSettings({ review: { ...this.settings, extend } });
      this.emit('change');
      return null;
    }
    const spec = customStudySearch(c)!;
    return this.saveSession({ id: 'custom', name: spec.name, search: spec.search, limit: 100, order: spec.order, reschedule: spec.reschedule });
  }

  // ---------- internals ----------

  private ids(id: string | string[]): string[] {
    return Array.isArray(id) ? id : [id];
  }

  private async bodies(id: string | string[], make: (card: string) => EventBody): Promise<EventBody[]> {
    const out: EventBody[] = [];
    for (const i of this.ids(id)) out.push(make(await this.ensureStable(i)));
    return out;
  }

  private async recordMany(bodies: EventBody[], now: number, undoable: boolean): Promise<ReviewEvent[]> {
    if (!bodies.length) return [];
    const t = now;
    const events = bodies.map((body) => ({ v: 1, id: `${this.device}:${t}:${this.seq++}`, t, ...body }) as ReviewEvent);
    const d = new Date(t);
    const file = `${REVIEW_LOG_DIR}/${this.device}/${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.jsonl`;
    await this.hive.appendConfigText(file, events.map((e) => `${JSON.stringify(e)}\n`).join(''));
    this.events.push(...events);
    if (undoable) this.undoStack.push(events);
    if (events.some((e) => e.k === 'undo') || t < (this.reviews.at(-1)?.t ?? 0)) {
      this.replayAll();
    } else {
      const settings = this.settings;
      for (const ev of events) {
        let s = this.states.get(ev.card);
        if (!s) this.states.set(ev.card, (s = newCardState(ev.t)));
        const entry = applyTracked(presetFor(settings, this.card(ev.card)?.deck ?? ''), s, ev, settings.dayStartHour, this.dayLoad);
        if (entry) this.reviews.push(entry);
      }
    }
    this.emit('change');
    return events;
  }

  /** Writes a block id for a provisional card and returns its stable id. */
  private async ensureStable(id: string): Promise<string> {
    id = this.resolveId(id);
    const card = this.card(id);
    if (!card || !card.provisional) return id;
    const text = this.hive.text(card.notePath);
    if (text === undefined) return id;
    const taken = new Set(this.cards().map((c) => c.key));
    let block = newCardBlockId();
    while (taken.has(block)) block = newCardBlockId();
    // Every card from this source (reverse, other clozes) gets the stable key too.
    const rename = (c: string) => (c === card.key || c.startsWith(`${card.key}/`) ? `${block}${c.slice(card.key.length)}` : c);
    // Old ids still in a window (the study screen, card info, the browser) keep finding their card.
    for (const c of this.byNote.get(card.notePath) ?? []) if (rename(c.id) !== c.id) this.aliases.set(c.id, rename(c.id));
    await this.hive.write(card.notePath, writeCardId(text, card, block, setFrontmatter));
    this.reparse(card.notePath);
    for (const run of this.runs.values()) {
      run.cards = run.cards.map(rename);
      run.seen = new Set([...run.seen].map(rename));
      run.preview = new Map([...run.preview].map(([k, v]) => [rename(k), v]));
    }
    return rename(card.id);
  }

  /** Ids of every card made from the same note as `id` (for burying or suspending a whole note). */
  noteCards(id: string): string[] {
    const card = this.card(id);
    return card ? (this.byNote.get(card.notePath) ?? []).map((c) => c.id) : [];
  }

  /** A card type by name: one defined in `Card types/`, else a built-in one. */
  cardType(name: string): CardType | undefined {
    return this.types.get(name.trim().toLowerCase()) ?? builtinCardType(name);
  }

  /** Every card type: the built-in ones, then the hive's own (which win on a shared name). */
  cardTypes(): CardType[] {
    const own = [...this.types.values()];
    const names = new Set(own.map((t) => t.name.toLowerCase()));
    return [...BUILTIN_CARD_TYPES.filter((t) => !names.has(t.name.toLowerCase())), ...own].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Reads a card type note; returns whether the set of types changed. */
  private readType(path: string): boolean {
    const name = cardTypeNameOf(path);
    if (!name) return false;
    const text = this.hive.text(path);
    const before = JSON.stringify(this.types.get(name.toLowerCase()) ?? null);
    if (text === undefined) this.types.delete(name.toLowerCase());
    else this.types.set(name.toLowerCase(), parseCardType(text, name, path));
    return before !== JSON.stringify(this.types.get(name.toLowerCase()) ?? null);
  }

  /** Re-reads one note's cards after it was changed outside the store, and tells listeners. */
  refresh(path: string): void {
    this.reparse(path);
    this.emit('change');
  }

  private reparse(path: string): void {
    if (cardTypeNameOf(path)) {
      // A card type isn't a card note; when it changes, the notes that use it change too.
      this.byNote.delete(path);
      if (this.readType(path)) for (const p of this.hive.notes.keys()) if (!cardTypeNameOf(p)) this.reparseOne(p);
      return;
    }
    this.reparseOne(path);
  }

  private reparseOne(path: string): void {
    const note = this.hive.notes.get(path);
    const text = this.hive.text(path);
    if (!note || text === undefined || !isCardNote(note, this.settings.scope)) {
      this.byNote.delete(path);
      return;
    }
    const cards = parseCards(text, path, { cardType: (n) => this.cardType(n) });
    if (cards.length) this.byNote.set(path, cards);
    else this.byNote.delete(path);
  }

  /** Re-reads cards from every note (after a scope change, for example). */
  reparseAll(): void {
    this.byNote.clear();
    this.types.clear();
    // Card types first, so the notes that use them find them.
    for (const path of this.hive.notes.keys()) this.readType(path);
    for (const path of this.hive.notes.keys()) if (!cardTypeNameOf(path)) this.reparseOne(path);
    this.emit('change');
  }

  private handleChange(e: HiveEvent): void {
    if (e.type === 'rename') {
      this.byNote.delete(e.oldPath);
      if (cardTypeNameOf(e.oldPath)) this.reparse(e.oldPath);
    }
    if (e.type === 'delete') {
      this.byNote.delete(e.path);
      if (cardTypeNameOf(e.path)) this.reparse(e.path);
    } else this.reparse(e.path);
    this.emit('change');
  }
}
