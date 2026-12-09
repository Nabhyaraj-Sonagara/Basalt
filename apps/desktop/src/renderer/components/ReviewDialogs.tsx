import { useState } from 'react';
import { Button, Select } from '@basalt/ui';
import { DEFAULT_PRESET, PRESET_KEYS, presetFor, type CustomStudy, type HiveSettings, type NamedPreset, type ReviewPreset, type SessionOrder, type StudySession } from '@basalt/core/browser';
import { api, errorToast } from '../lib/actions';
import { setState, toast, useStore } from '../lib/store';
import { LabeledToggle } from './LabeledToggle';
import { PresetFields } from './PresetFields';
import { FsrsPanel } from './FsrsPanel';

type Review = HiveSettings['review'];

/** Saves only the given review keys (the main process merges them) and keeps the store in step. */
async function saveReview(patch: Partial<Review>): Promise<void> {
  try {
    const next = await api().hive.saveSettings({ review: patch as Review });
    setState((s) => ({ hive: s.hive && { ...s.hive, info: { ...s.hive.info, settings: next } } }));
  } catch (e) {
    errorToast("Couldn't save the deck options", e);
  }
}

function Overlay({ label, className, onClose, children }: { label: string; className?: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <div className={`dialog ${className ?? ''}`} role="dialog" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

const deckLabel = (d: string) => (d ? d.replace(/\//g, ' / ') : 'All decks');

/** Choose, edit and share the preset a deck uses. Changes save as you make them. */
export function DeckOptionsDialog({ deck, onClose }: { deck: string; onClose: () => void }) {
  const r = useStore((s) => s.hive!.info.settings.review);
  const presets = r.presets ?? [];
  const current = presetFor(r, deck);
  const [naming, setNaming] = useState<null | 'new' | 'rename'>(null);
  const [name, setName] = useState('');
  const users = (id: string) => Object.values(r.deckPresets ?? {}).filter((x) => x === id).length;

  const use = (id: string) => void saveReview({ deckPresets: { ...r.deckPresets, [deck]: id } });
  const edit = (patch: Partial<ReviewPreset>) => {
    if (current.id === 'default') void saveReview(patch);
    else void saveReview({ presets: presets.map((p) => (p.id === current.id ? { ...p, ...patch } : p)) });
  };
  const commitName = () => {
    const n = name.trim();
    if (!n) return setNaming(null);
    if (naming === 'new') {
      // A new preset starts as a copy of the one the deck uses now.
      const base = {} as Record<string, unknown>;
      for (const k of PRESET_KEYS) base[k] = current[k] ?? DEFAULT_PRESET[k];
      const p: NamedPreset = { ...(base as unknown as ReviewPreset), id: `p${Date.now().toString(36)}`, name: n };
      void saveReview({ presets: [...presets, p], deckPresets: { ...r.deckPresets, [deck]: p.id } });
    } else {
      void saveReview({ presets: presets.map((p) => (p.id === current.id ? { ...p, name: n } : p)) });
    }
    setNaming(null);
  };
  const remove = () => {
    const id = current.id;
    const deckPresets = Object.fromEntries(Object.entries(r.deckPresets ?? {}).map(([d, v]) => [d, v === id ? '' : v]));
    void saveReview({ presets: presets.filter((p) => p.id !== id), deckPresets });
    toast({ tone: 'neutral', title: `Deleted the “${current.name}” preset`, body: 'Its decks use their parent deck’s preset again.' }, 3000);
  };

  return (
    <Overlay label="Deck options" className="dialog-wide dialog-deck-options" onClose={onClose}>
      <h2>Options for {deckLabel(deck)}</h2>
      <div className="preset-bar">
        <label className="dialog-field grow">
          Preset
          <Select
            aria-label="Preset"
            value={current.id}
            options={[{ value: 'default', label: 'Default' }, ...presets.map((p) => ({ value: p.id, label: p.name }))]}
            onChange={(e) => use(e.target.value)}
          />
        </label>
        {naming ? (
          <label className="dialog-field grow">
            {naming === 'new' ? 'New preset name' : 'Preset name'}
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') (e.stopPropagation(), setNaming(null));
              }}
            />
          </label>
        ) : (
          <div className="preset-actions">
            <Button size="sm" variant="secondary" onClick={() => (setName(`${deckLabel(deck)} options`), setNaming('new'))}>
              New preset
            </Button>
            {current.id !== 'default' ? (
              <>
                <Button size="sm" variant="quiet" onClick={() => (setName(current.name), setNaming('rename'))}>
                  Rename
                </Button>
                <Button size="sm" variant="quiet" onClick={remove}>
                  Delete
                </Button>
              </>
            ) : null}
          </div>
        )}
      </div>
      <p className="muted small">
        {current.id === 'default' ? 'Default is shared by every deck without its own preset, and is also in Settings → Flashcards.' : `Used by ${users(current.id)} deck${users(current.id) === 1 ? '' : 's'} and the decks inside them.`}
      </p>
      <div className="dialog-scroll">
        <PresetFields key={current.id} p={current} set={edit} />
        <FsrsPanel key={`fsrs-${current.id}`} deck={deck} preset={current} set={edit} />
      </div>
      <div className="dialog-actions">
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Overlay>
  );
}

const ORDERS: { value: SessionOrder; label: string }[] = [
  { value: 'random', label: 'Random' },
  { value: 'due', label: 'Due date' },
  { value: 'added', label: 'Order added' },
  { value: 'retrievability', label: 'Most likely forgotten first' },
  { value: 'interval-asc', label: 'Shortest interval first' },
  { value: 'interval-desc', label: 'Longest interval first' },
  { value: 'lapses', label: 'Most lapses first' },
  { value: 'reviews', label: 'Most reviews first' },
];

/** Create or edit a study session: a saved search to study, without moving cards. */
export function SessionDialog({ session, deck, onClose, onSaved }: { session?: StudySession; deck?: string; onClose: () => void; onSaved: (s: StudySession) => void }) {
  const [s, setS] = useState<StudySession>(
    session ?? {
      id: `s${Date.now().toString(36)}`,
      name: deck ? `${deckLabel(deck)} session` : 'Study session',
      search: deck ? `deck:"${deck}" is:due` : 'is:due',
      limit: 100,
      order: 'due',
      reschedule: true,
    },
  );
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<StudySession>) => setS((x) => ({ ...x, ...patch }));
  const preview = s.previewSecs ?? [60, 600, 0];
  const save = async () => {
    setBusy(true);
    try {
      const saved = await api().review.saveSession({ ...s, name: s.name.trim() || 'Study session', previewSecs: s.reschedule ? undefined : preview });
      const n = await api().review.rebuildSession(saved.id);
      toast({ tone: n ? 'success' : 'neutral', title: n ? `${n} card${n === 1 ? '' : 's'} to study` : 'No cards match yet', body: n ? undefined : 'The session is saved; it fills up when cards match.' }, 2500);
      onSaved(saved);
    } catch (e) {
      errorToast("Couldn't save the session", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay label="Study session" className="dialog-wide" onClose={onClose}>
      <h2>{session ? 'Edit study session' : 'New study session'}</h2>
      <p>Study the cards a search finds, wherever they live. Cards stay in their decks.</p>
      <label className="dialog-field">
        Name
        <input value={s.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="dialog-field">
        Search
        <input value={s.search} spellCheck={false} placeholder='deck:Spanish is:due' onChange={(e) => set({ search: e.target.value })} />
      </label>
      <p className="muted small">
        Try <code>is:due</code>, <code>is:new</code>, <code>rated:7:1</code> (forgotten this week), <code>prop:ivl&gt;=30</code>, <code>flag:1</code> or <code>tag:verbs</code>.
      </p>
      <div className="dialog-row">
        <label className="dialog-field">
          Limit
          <input type="number" min={1} max={9999} value={s.limit} onChange={(e) => set({ limit: Number(e.target.value) || 1 })} />
        </label>
        <label className="dialog-field grow">
          Order
          <Select value={s.order} options={ORDERS} onChange={(e) => set({ order: e.target.value as SessionOrder })} />
        </label>
      </div>
      <LabeledToggle label="Add a second search" checked={!!s.second} onChange={(v) => set({ second: v ? { search: 'is:new', limit: 20, order: 'added' } : undefined })} />
      {s.second ? (
        <div className="dialog-row">
          <label className="dialog-field grow">
            Then
            <input value={s.second.search} spellCheck={false} onChange={(e) => set({ second: { ...s.second!, search: e.target.value } })} />
          </label>
          <label className="dialog-field">
            Limit
            <input type="number" min={1} max={9999} value={s.second.limit} onChange={(e) => set({ second: { ...s.second!, limit: Number(e.target.value) || 1 } })} />
          </label>
          <label className="dialog-field">
            Order
            <Select value={s.second.order} options={ORDERS} onChange={(e) => set({ second: { ...s.second!, order: e.target.value as SessionOrder } })} />
          </label>
        </div>
      ) : null}
      <LabeledToggle label="Answers change when cards come back" checked={s.reschedule} onChange={(v) => set({ reschedule: v })} />
      {!s.reschedule ? (
        <div className="dialog-row">
          {(['Again', 'Hard', 'Good'] as const).map((label, i) => (
            <label key={label} className="dialog-field">
              {label} shows it again after
              <span className="number-setting">
                <input
                  type="number"
                  min={0}
                  max={86400}
                  value={preview[i]}
                  onChange={(e) => {
                    const next = [...preview] as [number, number, number];
                    next[i] = Math.max(0, Number(e.target.value) || 0);
                    set({ previewSecs: next });
                  }}
                />
                <span className="muted">s</span>
              </span>
            </label>
          ))}
        </div>
      ) : null}
      {!s.reschedule ? <p className="muted small">Preview: answers don’t change the cards’ schedule. 0 seconds means the card is done for this session; Easy always is.</p> : null}
      <div className="dialog-actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || !s.search.trim()} onClick={() => void save()}>
          {session ? 'Save' : 'Create and study'}
        </Button>
      </div>
    </Overlay>
  );
}

type Choice = CustomStudy['kind'];
const CHOICES: { value: Choice; label: string; hint: string }[] = [
  { value: 'more-new', label: 'More new cards today', hint: 'Raise today’s new card limit for this deck.' },
  { value: 'more-review', label: 'More reviews today', hint: 'Raise today’s review limit for this deck.' },
  { value: 'forgotten', label: 'Review forgotten cards', hint: 'Cards you answered Again recently. Answers don’t change their schedule.' },
  { value: 'ahead', label: 'Review ahead', hint: 'Cards due in the next few days, studied now.' },
  { value: 'preview-new', label: 'Preview new cards', hint: 'New cards added recently. Answers don’t change their schedule.' },
  { value: 'tags', label: 'Study by tag', hint: 'Cards from notes with these tags.' },
];

/** Anki-style custom study: extra cards today, or a one-off session. */
export function CustomStudyDialog({ deck, onClose, onSession }: { deck: string; onClose: () => void; onSession: (s: StudySession) => void }) {
  const [kind, setKind] = useState<Choice>('more-new');
  const [n, setN] = useState(10);
  const [tags, setTags] = useState('');
  const [state, setStateFilter] = useState<'new' | 'due' | 'all'>('all');
  const [busy, setBusy] = useState(false);
  const label = kind === 'more-new' || kind === 'more-review' ? 'Extra cards' : kind === 'ahead' ? 'Days ahead' : kind === 'tags' ? null : 'Days back';
  const run = async () => {
    setBusy(true);
    try {
      const choice: CustomStudy =
        kind === 'tags'
          ? { kind, deck, state, tags: tags.split(/[\s,]+/).filter(Boolean) }
          : kind === 'more-new' || kind === 'more-review'
            ? { kind, deck, n }
            : { kind, deck, days: n };
      const s = await api().review.customStudy(choice);
      if (s) {
        const count = await api().review.rebuildSession(s.id);
        if (!count) {
          toast({ tone: 'neutral', title: 'No cards match', body: 'Try more days, or other tags.' }, 3000);
          return;
        }
        onSession(s);
      } else {
        toast({ tone: 'success', title: kind === 'more-new' ? `${n} more new cards today` : `${n} more reviews today` }, 2500);
        onClose();
      }
    } catch (e) {
      errorToast("Couldn't start custom study", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay label="Custom study" onClose={onClose}>
      <h2>Custom study: {deckLabel(deck)}</h2>
      <div className="choice-list" role="radiogroup" aria-label="Custom study">
        {CHOICES.map((c) => (
          <label key={c.value} className={`choice${kind === c.value ? ' on' : ''}`}>
            <input
              type="radio"
              name="custom-study"
              checked={kind === c.value}
              onChange={() => {
                setKind(c.value);
                setN(c.value === 'more-new' || c.value === 'more-review' ? 10 : c.value === 'ahead' ? 3 : c.value === 'forgotten' ? 1 : 7);
              }}
            />
            <span>
              <span className="choice-label">{c.label}</span>
              <span className="choice-hint">{c.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {label ? (
        <label className="dialog-field">
          {label}
          <input type="number" min={1} max={9999} value={n} onChange={(e) => setN(Math.max(1, Number(e.target.value) || 1))} />
        </label>
      ) : (
        <div className="dialog-row">
          <label className="dialog-field grow">
            Tags
            <input value={tags} placeholder="verbs, chapter-2" onChange={(e) => setTags(e.target.value)} />
          </label>
          <label className="dialog-field">
            Cards
            <Select
              aria-label="Cards"
              value={state}
              options={[
                { value: 'all', label: 'All' },
                { value: 'due', label: 'Due' },
                { value: 'new', label: 'New' },
              ]}
              onChange={(e) => setStateFilter(e.target.value as 'new' | 'due' | 'all')}
            />
          </label>
        </div>
      )}
      <div className="dialog-actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => void run()}>
          {kind === 'more-new' || kind === 'more-review' ? 'Add' : 'Study'}
        </Button>
      </div>
    </Overlay>
  );
}
