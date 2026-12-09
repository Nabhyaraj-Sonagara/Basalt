// Underlines card lines whose front another card in the same deck already has, as you write.
// The check runs in the main process (which knows every card) a moment after typing stops.
import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { isCardNote, parseCards, parseNote, stripHtml, type CardRecord } from '@basalt/core/browser';

export interface DuplicateHit {
  line: number;
  others: { notePath: string; line: number }[];
}

const setHits = StateEffect.define<DuplicateHit[]>();

const hitsField = StateField.define<DuplicateHit[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setHits)) return e.value;
    // Edits move lines about; the next check puts the marks back where they belong.
    return tr.docChanged ? [] : value;
  },
});

const marks = EditorView.decorations.compute([hitsField], (state) => {
  const b = new RangeSetBuilder<Decoration>();
  for (const h of [...state.field(hitsField)].sort((x, y) => x.line - y.line)) {
    if (h.line + 1 > state.doc.lines) continue;
    const line = state.doc.line(h.line + 1);
    if (line.length === 0) continue;
    const where = h.others
      .slice(0, 3)
      .map((o) => `${o.notePath.replace(/\.md$/i, '')} (line ${o.line + 1})`)
      .join(', ');
    b.add(line.from, line.to, Decoration.mark({ class: 'cm-card-duplicate', attributes: { title: `Another card in this deck has the same front: ${where}${h.others.length > 3 ? '…' : ''}` } }));
  }
  return b.finish() as DecorationSet;
});

/** What a card's note is known by, as the main process compares it (one per card source). */
function frontOf(c: CardRecord, lines: string[]): string | null {
  if (c.kind === 'occlusion' || c.template) return null;
  if (c.kind === 'cloze') return lines[c.line].replace(/[ \t]\^[A-Za-z0-9-]+[ \t]*$/, '').replace(/\{\{c\d+(?:,\d+)*::([\s\S]*?)(?:::[^}]*)?\}\}/g, '$1');
  return c.kind === 'reverse' && /\/r$/.test(c.id) ? c.back : c.front;
}

// Same as plainFront in core's card tools.
const plain = (s: string) =>
  stripHtml(s)
    .replace(/[*_`~=]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

export function cardDuplicates(opts: {
  sourcePath: () => string;
  scope: () => 'tagged' | 'all';
  check: (path: string, items: { front: string; deck: string; line: number }[]) => Promise<DuplicateHit[]>;
}) {
  const plugin = ViewPlugin.fromClass(
    class {
      timer: number | null = null;
      seq = 0;
      constructor(readonly view: EditorView) {
        this.schedule(300);
      }
      update(u: ViewUpdate) {
        if (!u.docChanged) return;
        this.seq++; // an answer to an older text no longer fits
        this.schedule(700);
      }
      schedule(ms: number) {
        if (this.timer != null) clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.run(), ms);
      }
      async run() {
        this.timer = null;
        const seq = ++this.seq;
        const text = this.view.state.doc.toString();
        const path = opts.sourcePath();
        if (!text.includes('::') || !isCardNote(parseNote(text), opts.scope())) return this.apply(seq, []);
        const lines = text.split('\n');
        const seen = new Set<string>();
        const items = parseCards(text, path).flatMap((c) => {
          if (seen.has(c.key)) return [];
          seen.add(c.key);
          const front = frontOf(c, lines);
          return front && plain(front) ? [{ front, deck: c.deck, line: c.line }] : [];
        });
        if (!items.length) return this.apply(seq, []);
        // Twins within this note are found here; other notes are asked about.
        const local = new Map<string, number[]>();
        for (const it of items) {
          const k = `${it.deck}\u0000${plain(it.front)}`;
          local.set(k, [...(local.get(k) ?? []), it.line]);
        }
        const hits = new Map<number, DuplicateHit>();
        for (const ls of local.values()) {
          if (ls.length < 2) continue;
          for (const l of ls) hits.set(l, { line: l, others: ls.filter((o) => o !== l).map((o) => ({ notePath: path, line: o })) });
        }
        try {
          for (const h of await opts.check(path, items)) hits.set(h.line, { line: h.line, others: [...(hits.get(h.line)?.others ?? []), ...h.others] });
        } catch {
          /* the other notes can't be checked; this note's twins still show */
        }
        this.apply(seq, [...hits.values()]);
      }
      apply(seq: number, hits: DuplicateHit[]) {
        if (seq !== this.seq) return;
        if (!hits.length && !this.view.state.field(hitsField).length) return;
        this.view.dispatch({ effects: setHits.of(hits) });
      }
      destroy() {
        if (this.timer != null) clearTimeout(this.timer);
        this.seq++;
      }
    },
  );
  return [hitsField, marks, plugin];
}
