import { useEffect, useRef, useState } from 'react';
import { Button, Select } from '@basalt/ui';
import { api, errorToast } from '../lib/actions';
import { setState, toast, useStore } from '../lib/store';

type Kind = 'basic' | 'reverse' | 'cloze';
type Field = 'front' | 'back' | 'text';

const KINDS: { value: Kind; label: string }[] = [
  { value: 'basic', label: 'Basic' },
  { value: 'reverse', label: 'Basic and reversed' },
  { value: 'cloze', label: 'Cloze' },
];
const FIELDS: Record<Kind, { key: Field; label: string; hint: string }[]> = {
  basic: [
    { key: 'front', label: 'Front', hint: 'The question' },
    { key: 'back', label: 'Back', hint: 'The answer' },
  ],
  reverse: [
    { key: 'front', label: 'Front', hint: 'A term' },
    { key: 'back', label: 'Back', hint: 'Its meaning (also asked the other way round)' },
  ],
  cloze: [{ key: 'text', label: 'Text', hint: 'Select words and press Mod+Shift+C to hide them' }],
};

const MEMORY = 'basalt.addCard';
interface Memory {
  path?: string;
  kind?: Kind;
  sticky?: Field[];
  values?: Partial<Record<Field, string>>;
}
function remember(): Memory {
  try {
    return JSON.parse(localStorage.getItem(MEMORY) ?? '{}') as Memory;
  } catch {
    return {};
  }
}
function save(m: Memory): void {
  try {
    localStorage.setItem(MEMORY, JSON.stringify(m));
  } catch {
    /* private window: nothing to keep */
  }
}

/** One field's text as part of a single card line. */
const oneLine = (s: string) => s.trim().replace(/\r?\n/g, '<br>');

/** Wraps the selection in the next cloze number. */
function addCloze(el: HTMLTextAreaElement, value: string, set: (v: string) => void): void {
  const nums = [...value.matchAll(/\{\{c(\d+)::/g)].map((m) => Number(m[1]));
  const n = (nums.length ? Math.max(...nums) : 0) + 1;
  const { selectionStart: a, selectionEnd: b } = el;
  const next = `${value.slice(0, a)}{{c${n}::${value.slice(a, b)}}}${value.slice(b)}`;
  set(next);
  requestAnimationFrame(() => {
    const at = b === a ? a + `{{c${n}::`.length : b + `{{c${n}::}}`.length;
    el.setSelectionRange(at, at);
  });
}

/** Add cards one after another to a note; pinned fields keep their text for the next card. */
export function AddCardDialog() {
  const open = useStore((s) => s.addCard);
  if (!open) return null;
  return <AddCard initialPath={open.path} onClose={() => setState({ addCard: null })} />;
}

function AddCard({ initialPath, onClose }: { initialPath?: string; onClose: () => void }) {
  const notes = useStore((s) => s.notesByPath);
  const mem = useRef(remember()).current;
  const [path, setPath] = useState(initialPath ?? mem.path ?? 'Flashcards.md');
  const [kind, setKind] = useState<Kind>(mem.kind ?? 'basic');
  const [sticky, setSticky] = useState<Set<Field>>(new Set(mem.sticky ?? []));
  const [values, setValues] = useState<Partial<Record<Field, string>>>(() => {
    const keep: Partial<Record<Field, string>> = {};
    for (const f of mem.sticky ?? []) keep[f] = mem.values?.[f] ?? '';
    return keep;
  });
  const [info, setInfo] = useState<{ deck: string; cards: number } | null>(null);
  const [dupes, setDupes] = useState(0);
  const [added, setAdded] = useState(0);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLTextAreaElement>(null);
  const fields = FIELDS[kind];
  const exists = notes.has(path);

  useEffect(() => {
    let live = true;
    if (!exists) return setInfo(null);
    void api()
      .review.noteDeck(path)
      .then((i) => live && setInfo(i))
      .catch(() => live && setInfo(null));
    return () => {
      live = false;
    };
  }, [path, exists, added]);

  // Warn about a card with the same front in the same deck.
  const front = kind === 'cloze' ? (values.text ?? '').replace(/\{\{c\d+::([\s\S]*?)(?:::[^}]*)?\}\}/g, '$1') : (values.front ?? '');
  useEffect(() => {
    if (!front.trim() || !info) return setDupes(0);
    let live = true;
    const t = setTimeout(() => {
      void api()
        .review.duplicatesOf('', [{ front: oneLine(front), deck: info.deck, line: 0 }])
        .then((r) => live && setDupes(r[0]?.others.length ?? 0))
        .catch(() => {});
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [front, info]);

  const set = (f: Field, v: string) => setValues((x) => ({ ...x, [f]: v }));
  const toggleSticky = (f: Field) =>
    setSticky((s) => {
      const n = new Set(s);
      if (n.has(f)) n.delete(f);
      else n.add(f);
      return n;
    });

  const line = (): string | null => {
    if (kind === 'cloze') {
      const t = oneLine(values.text ?? '');
      return /\{\{c\d+::/.test(t) ? t : null;
    }
    const f = oneLine(values.front ?? '');
    const b = oneLine(values.back ?? '');
    return f && b ? `${f} ${kind === 'reverse' ? ':::' : '::'} ${b}` : null;
  };

  const add = async () => {
    const l = line();
    if (!l) {
      toast({ tone: 'danger', title: kind === 'cloze' ? 'Hide at least one part' : 'Fill in both sides', body: kind === 'cloze' ? 'Select words and press Mod+Shift+C, or write {{c1::words}}.' : undefined }, 3000);
      return;
    }
    const target = path.trim().replace(/^\/+/, '');
    if (!target) return;
    const file = /\.md$/i.test(target) ? target : `${target}.md`;
    setBusy(true);
    try {
      if (!notes.has(file)) await api().hive.create(file, `# ${file.split('/').pop()!.replace(/\.md$/i, '')}\n`);
      const count = await api().review.addCards(file, [l]);
      setAdded((n) => n + 1);
      setPath(file);
      const next: Partial<Record<Field, string>> = {};
      for (const f of sticky) next[f] = values[f] ?? '';
      setValues(next);
      save({ path: file, kind, sticky: [...sticky], values: next });
      toast({ tone: 'success', title: 'Card added', body: `${file.replace(/\.md$/i, '')} now has ${count} card${count === 1 ? '' : 's'}.` }, 1800);
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLTextAreaElement>(`.add-card textarea[data-field]:not([data-sticky="true"])`) ?? first.current;
        el?.focus();
      });
    } catch (e) {
      errorToast("Couldn't add the card", e);
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    save({ path, kind, sticky: [...sticky], values });
    onClose();
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}>
      <div
        className="dialog dialog-wide add-card"
        role="dialog"
        aria-label="Add a flashcard"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void add();
          }
        }}
      >
        <h2>Add a flashcard</h2>
        <div className="dialog-row">
          <label className="dialog-field grow">
            Note
            <input list="add-card-notes" value={path} spellCheck={false} onChange={(e) => setPath(e.target.value)} aria-describedby="add-card-deck" />
            <datalist id="add-card-notes">
              {[...notes.keys()].slice(0, 2000).map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </label>
          <label className="dialog-field">
            Type
            <Select aria-label="Card type" value={kind} options={KINDS} onChange={(e) => setKind(e.target.value as Kind)} />
          </label>
        </div>
        <p className="muted small" id="add-card-deck">
          {exists ? (info ? `Deck ${info.deck.replace(/\//g, ' / ') || 'Default'} · ${info.cards} card${info.cards === 1 ? '' : 's'} in this note` : ' ') : 'A new note is made for the card.'}
        </p>
        {fields.map((f, i) => (
          <div key={f.key} className="dialog-field add-card-field">
            <span className="add-card-label">
              <label htmlFor={`add-card-${f.key}`}>{f.label}</label>
              <button
                type="button"
                className={`pin-btn${sticky.has(f.key) ? ' on' : ''}`}
                aria-pressed={sticky.has(f.key)}
                title={sticky.has(f.key) ? 'Pinned: kept for the next card' : 'Pin: keep this field for the next card'}
                onClick={() => toggleSticky(f.key)}
              >
                {sticky.has(f.key) ? 'Pinned' : 'Pin'}
              </button>
            </span>
            <textarea
              id={`add-card-${f.key}`}
              ref={i === 0 ? first : undefined}
              autoFocus={i === 0}
              data-field={f.key}
              data-sticky={sticky.has(f.key)}
              rows={kind === 'cloze' ? 4 : 2}
              placeholder={f.hint}
              value={values[f.key] ?? ''}
              onChange={(e) => set(f.key, e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'c' && f.key === 'text') {
                  e.preventDefault();
                  addCloze(e.currentTarget, values.text ?? '', (v) => set('text', v));
                }
              }}
            />
          </div>
        ))}
        {dupes ? (
          <p className="add-card-dupe" role="status">
            A card with this front is already in this deck{dupes > 1 ? ` (${dupes} times)` : ''}.
          </p>
        ) : null}
        <div className="dialog-actions">
          <span className="muted small grow">{added ? `${added} added` : 'Mod+Enter adds the card'}</span>
          <Button variant="quiet" onClick={close}>
            Close
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void add()}>
            Add
          </Button>
        </div>
      </div>
    </div>
  );
}
