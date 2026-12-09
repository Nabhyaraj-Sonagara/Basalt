// The flashcard store for an open hive. Node only.
//
// Cards come from notes (cards.ts). History is an append-only log of events, one JSON object
// per line, in `.basalt/review/log/<device>/<yyyy-mm>.jsonl`. Each device only ever appends to
// its own files, so file-level sync never produces a conflict, and replay merges everything.
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { isCardNote, newCardBlockId, parseCards, writeBlockId, type CardRecord } from './cards';
import { CONFIG_DIR, type Hive, type HiveEvent } from './hive';
import {
  DEFAULT_REVIEW_SETTINGS,
  applyEvent,
  deckCounts,
  deckTree,
  nextCard,
  previewAnswers,
  replay,
  retrievability,
  scheduler,
  stateName,
  newCardState,
  type CardState,
  type DeckCounts,
  type DeckNode,
  type ReviewEntry,
  type ReviewEvent,
  type ReviewRating,
  type ReviewSettings,
  type StudyCard,
  type StudyStep,
} from './review';

export const REVIEW_LOG_DIR = 'review/log';

const safeDevice = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'device';

export class ReviewStore extends EventEmitter {
  private byNote = new Map<string, CardRecord[]>();
  private events: ReviewEvent[] = [];
  private eventIds = new Set<string>();
  states = new Map<string, CardState>();
  reviews: ReviewEntry[] = [];
  private seq = 0;
  /** Events this session can undo, newest last. */
  private undoStack: ReviewEvent[] = [];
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
    this.eventIds = new Set(events.map((e) => e.id));
    this.replayAll();
    this.emit('change');
  }

  /** Replays the whole log with the current settings. */
  replayAll(): void {
    const r = replay(this.events, this.settings);
    this.states = r.states;
    this.reviews = r.reviews;
  }

  cards(): CardRecord[] {
    return [...this.byNote.values()].flat();
  }

  card(id: string): CardRecord | undefined {
    for (const list of this.byNote.values()) {
      const c = list.find((x) => x.id === id);
      if (c) return c;
    }
    return undefined;
  }

  private input(now = this.clock()) {
    return { cards: this.cards(), states: this.states, reviews: this.reviews, settings: this.settings, now };
  }

  decks(now = this.clock()): DeckNode[] {
    return deckTree(this.input(now));
  }

  counts(deck: string, now = this.clock()): DeckCounts {
    return deckCounts(this.input(now), deck);
  }

  study(id: string, now = this.clock()): StudyCard | null {
    const card = this.card(id);
    if (!card) return null;
    const s = this.states.get(id);
    return {
      card,
      state: s ? stateName(s.fsrs.state) : 'new',
      next: previewAnswers(s, now, this.settings),
      reps: s?.fsrs.reps ?? 0,
      lapses: s?.fsrs.lapses ?? 0,
      retrievability: retrievability(s, now, this.settings),
    };
  }

  /** The next card to study in `deck` (`''` for all decks), with the remaining counts. */
  next(deck: string, now = this.clock(), skip: string[] = []): StudyStep {
    const input = this.input(now);
    const card = nextCard(input, deck, new Set(skip));
    return { card: card ? this.study(card.id, now) : null, counts: deckCounts(input, deck), canUndo: this.canUndo };
  }

  /** Records an answer. A card answered for the first time gets its block id written into the note. */
  async answer(id: string, rating: ReviewRating, ms?: number, now = this.clock()): Promise<string> {
    const stable = await this.ensureStable(id);
    await this.record({ k: 'review', card: stable, r: rating, ...(ms ? { ms: Math.round(Math.min(ms, 3600000)) } : {}) }, now, true);
    return stable;
  }

  async bury(id: string, now = this.clock()): Promise<void> {
    await this.record({ k: 'bury', card: await this.ensureStable(id) }, now, true);
  }

  async suspend(id: string, now = this.clock()): Promise<void> {
    await this.record({ k: 'suspend', card: await this.ensureStable(id) }, now, true);
  }

  async unsuspend(id: string, now = this.clock()): Promise<void> {
    await this.record({ k: 'unsuspend', card: id }, now, false);
  }

  /** Undoes the most recent answer or action from this session. Returns the card it applied to. */
  async undo(now = this.clock()): Promise<string | null> {
    const last = this.undoStack.pop();
    if (!last) return null;
    await this.record({ k: 'undo', card: last.card, of: last.id }, now, false);
    return last.card;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** Every review of a card, oldest first. */
  history(id: string): ReviewEntry[] {
    return this.reviews.filter((r) => r.card === id);
  }

  // ---------- internals ----------

  private async record(body: Record<string, unknown> & { k: ReviewEvent['k']; card: string }, now: number, undoable: boolean): Promise<void> {
    const t = now;
    const ev = { v: 1, id: `${this.device}:${t}:${this.seq++}`, t, ...body } as ReviewEvent;
    const d = new Date(t);
    const file = `${REVIEW_LOG_DIR}/${this.device}/${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.jsonl`;
    await this.hive.appendConfigText(file, `${JSON.stringify(ev)}\n`);
    this.events.push(ev);
    this.eventIds.add(ev.id);
    if (undoable) this.undoStack.push(ev);
    if (ev.k === 'undo' || ev.t < (this.reviews.at(-1)?.t ?? 0)) {
      this.replayAll();
    } else {
      let s = this.states.get(ev.card);
      if (!s) this.states.set(ev.card, (s = newCardState(ev.t)));
      const entry = applyEvent(scheduler(this.settings), s, ev, this.settings.dayStartHour);
      if (entry) this.reviews.push(entry);
    }
    this.emit('change');
  }

  /** Writes a block id for a provisional card and returns its stable id. */
  private async ensureStable(id: string): Promise<string> {
    const card = this.card(id);
    if (!card || !card.provisional) return id;
    const text = this.hive.text(card.notePath);
    if (text === undefined) return id;
    const taken = new Set(this.cards().map((c) => c.key));
    let block = newCardBlockId();
    while (taken.has(block)) block = newCardBlockId();
    await this.hive.write(card.notePath, writeBlockId(text, card.endLine, block));
    this.reparse(card.notePath);
    const suffix = card.kind === 'reverse' ? '/r' : card.kind === 'cloze' ? `/c${card.ord}` : '';
    return `${block}${suffix}`;
  }

  private reparse(path: string): void {
    const note = this.hive.notes.get(path);
    const text = this.hive.text(path);
    if (!note || text === undefined || !isCardNote(note, this.settings.scope)) {
      this.byNote.delete(path);
      return;
    }
    const cards = parseCards(text, path);
    if (cards.length) this.byNote.set(path, cards);
    else this.byNote.delete(path);
  }

  /** Re-reads cards from every note (after a scope change, for example). */
  reparseAll(): void {
    this.byNote.clear();
    for (const path of this.hive.notes.keys()) this.reparse(path);
    this.emit('change');
  }

  private handleChange(e: HiveEvent): void {
    if (e.type === 'rename') this.byNote.delete(e.oldPath);
    if (e.type === 'delete') this.byNote.delete(e.path);
    else this.reparse(e.path);
    this.emit('change');
  }
}
