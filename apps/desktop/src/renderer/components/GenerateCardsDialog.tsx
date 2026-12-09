import { useState } from 'react';
import { Button, Select } from '@basalt/ui';
import type { FlashcardStyle, GeneratedCard } from '../../shared/api';
import { api, errorToast, openReview } from '../lib/actions';
import { getState, setState, toast, useStore } from '../lib/store';

const STYLES: { value: FlashcardStyle; label: string }[] = [
  { value: 'mixed', label: 'Mixed' },
  { value: 'basic', label: 'Question and answer' },
  { value: 'reverse', label: 'Both directions' },
  { value: 'cloze', label: 'Fill in the blank' },
];

const KIND_LABEL: Record<GeneratedCard['kind'], string> = { basic: 'Q&A', reverse: 'Both ways', cloze: 'Cloze' };

/** Ask the assistant for flashcards from a note, then choose which to keep. */
export function GenerateCardsDialog() {
  const open = useStore((s) => s.generateCards);
  const [count, setCount] = useState(10);
  const [style, setStyle] = useState<FlashcardStyle>('mixed');
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [cards, setCards] = useState<GeneratedCard[] | null>(null);
  const [keep, setKeep] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);

  // Reset when the dialog opens, during render so the first frame is right.
  const [openedWith, setOpenedWith] = useState(open);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setCards(null);
      setKeep(new Set());
      setExtra('');
      setBusy(null);
      setSaving(false);
    }
  }
  if (!open) return null;
  const title = getState().notesByPath.get(open.path)?.title ?? open.path;

  const close = () => {
    if (busy) void api().ai.cancelIllustrate(busy);
    setState({ generateCards: null });
  };

  const generate = async () => {
    const id = `fc${Date.now()}`;
    setBusy(id);
    try {
      const { cards: got } = await api().ai.flashcards({ id, notePath: open.path, selection: open.selection, count, style, instructions: extra });
      if (getState().generateCards !== open) return;
      setCards(got);
      setKeep(new Set(got.map((_, i) => i)));
    } catch (e) {
      if (getState().generateCards) errorToast("Couldn't write flashcards", e);
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    if (!cards) return;
    setSaving(true);
    try {
      const lines = cards.filter((_, i) => keep.has(i)).map((c) => c.line);
      await api().review.addCards(open.path, lines);
      setState({ generateCards: null });
      toast(
        {
          tone: 'success',
          title: `Added ${lines.length} card${lines.length === 1 ? '' : 's'} to ${title}`,
          body: 'They are under “Flashcards” at the end of the note.',
          action: { label: 'Study', onClick: () => openReview() },
        },
        5000,
      );
    } catch (e) {
      errorToast("Couldn't add the cards", e);
    } finally {
      setSaving(false);
    }
  };

  const toggle = (i: number) =>
    setKeep((k) => {
      const n = new Set(k);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div className="dialog dialog-wide dialog-generate-cards" role="dialog" aria-label="Generate flashcards">
        <h2>Generate flashcards</h2>
        <p>
          The assistant reads {open.selection ? 'the selected text of ' : ''}
          <strong>{title}</strong> and writes cards. You choose which to keep; they're added to the note as text you can edit.
        </p>
        {cards ? (
          <>
            <div className="generated-head">
              <label className="generated-all">
                <input
                  type="checkbox"
                  checked={keep.size === cards.length}
                  ref={(el) => {
                    if (el) el.indeterminate = keep.size > 0 && keep.size < cards.length;
                  }}
                  onChange={(e) => setKeep(e.target.checked ? new Set(cards.map((_, i) => i)) : new Set())}
                />
                {keep.size} of {cards.length} selected
              </label>
              <Button size="sm" variant="quiet" disabled={!!busy} onClick={() => void generate()}>
                {busy ? 'Writing…' : 'Try again'}
              </Button>
            </div>
            <ul className="generated-list" aria-label="Cards to add">
              {cards.map((c, i) => (
                <li key={c.line}>
                  <label className={`generated-card${keep.has(i) ? ' on' : ''}`}>
                    <input type="checkbox" checked={keep.has(i)} onChange={() => toggle(i)} />
                    <span className="generated-text">
                      <span className="generated-front">{c.front}</span>
                      <span className="generated-back">{c.back}</span>
                    </span>
                    <span className="state-chip">{KIND_LABEL[c.kind]}</span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="dialog-row">
            <label className="dialog-field">
              How many
              <input type="number" min={1} max={50} value={count} onChange={(e) => setCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
            </label>
            <label className="dialog-field">
              Kind
              <Select aria-label="Kind of card" value={style} options={STYLES} onChange={(e) => setStyle(e.target.value as FlashcardStyle)} />
            </label>
            <label className="dialog-field grow">
              Anything else? (optional)
              <input value={extra} placeholder="e.g. focus on dates, in Spanish" onChange={(e) => setExtra(e.target.value)} />
            </label>
          </div>
        )}
        <div className="dialog-actions">
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          {cards ? (
            <Button variant="primary" disabled={!keep.size || saving} onClick={() => void add()}>
              {saving ? 'Adding…' : `Add ${keep.size} card${keep.size === 1 ? '' : 's'}`}
            </Button>
          ) : (
            <Button variant="primary" disabled={!!busy} onClick={() => void generate()}>
              {busy ? 'Writing cards…' : 'Write cards'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
