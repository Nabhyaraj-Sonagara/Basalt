import { useEffect, useState } from 'react';
import { Button, Select } from '@basalt/ui';
import type { DeckNode } from '@basalt/core/browser';
import type { CardsImportOptions, CardsImportSummary } from '../../shared/api';
import { api, errorToast, openReview } from '../lib/actions';
import { getState, setState, toast, useStore } from '../lib/store';
import { LabeledToggle } from './LabeledToggle';

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function Overlay({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <div className="dialog dialog-wide dialog-cards-transfer" role="dialog" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

/** Import from, or export to, Anki packages and CSV. */
export function CardsTransferDialog() {
  const open = useStore((s) => s.cardsTransfer);
  if (!open) return null;
  const close = () => setState({ cardsTransfer: null });
  return open.mode === 'import' ? <ImportDialog onClose={close} /> : <ExportDialog query={open.query} onClose={close} />;
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<{ token: string; name: string; kind: 'package' | 'text' } | null>(null);
  const [opts, setOpts] = useState<CardsImportOptions>({ layout: 'lines', scheduling: true, duplicates: 'skip', folder: 'Anki', deck: '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<CardsImportSummary | null>(null);
  const set = (p: Partial<CardsImportOptions>) => setOpts((o) => ({ ...o, ...p }));

  const pick = async () => {
    try {
      const got = await api().review.pickImport();
      if (got) {
        setFile(got);
        // Mnemosyne files go to their own folder unless one was typed.
        const mnemosyne = /\.(cards|xml)$/i.test(got.name);
        setOpts((o) => (o.folder === 'Anki' && mnemosyne ? { ...o, folder: 'Mnemosyne' } : o.folder === 'Mnemosyne' && !mnemosyne ? { ...o, folder: 'Anki' } : o));
      }
    } catch (e) {
      errorToast("Couldn't open the file", e);
    }
  };
  const run = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const summary = await api().review.importFile(file.token, opts);
      if (getState().cardsTransfer) setDone(summary);
    } catch (e) {
      errorToast("Couldn't import the cards", e);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    const parts = [
      done.lines ? `${plural(done.lines, 'note')} as card lines` : '',
      done.noteFiles ? `${plural(done.noteFiles, 'note')} as notes of their own` : '',
    ].filter(Boolean);
    return (
      <Overlay label="Import flashcards" onClose={onClose}>
        <h2>Imported {plural(done.cards, 'card')}</h2>
        <ul className="import-summary" aria-label="What was imported">
          <li>{done.notes ? `${plural(done.notes, 'note')}: ${parts.join(', ')}.` : 'No new notes.'}</li>
          {done.reviews ? <li>{plural(done.reviews, 'past review')}, so cards keep their schedule.</li> : null}
          {done.media ? <li>{plural(done.media, 'picture or sound', 'pictures and sounds')} in Attachments.</li> : null}
          {done.cardTypes.length ? <li>Card types: {done.cardTypes.join(', ')} (in “Card types”).</li> : null}
          {done.skipped ? <li>{plural(done.skipped, 'note')} left out: already in this hive.</li> : null}
        </ul>
        {done.warnings.map((w) => (
          <p key={w} className="import-warning">
            {w}
          </p>
        ))}
        <div className="dialog-actions">
          <Button variant="quiet" onClick={onClose}>
            Done
          </Button>
          <Button
            variant="primary"
            disabled={!done.cards}
            onClick={() => {
              onClose();
              setState({ reviewDeck: done.decks.length === 1 ? done.decks[0] : '' });
              openReview();
            }}
          >
            Study
          </Button>
        </div>
      </Overlay>
    );
  }

  return (
    <Overlay label="Import flashcards" onClose={onClose}>
      <h2>Import flashcards</h2>
      <p>
        Bring in an Anki deck (<code>.apkg</code>), a whole Anki collection (<code>.colpkg</code>), a Mnemosyne file (<code>.cards</code> or <code>.xml</code>), or a CSV or text file with
        one card per row. Cards become notes you can edit; nothing is changed in the file you choose.
      </p>
      <div className="dialog-row import-file">
        <Button onClick={() => void pick()}>{file ? 'Choose another file…' : 'Choose a file…'}</Button>
        <span className={file ? 'import-file-name' : 'muted'}>{file ? file.name : 'No file chosen'}</span>
      </div>
      <div className="dialog-row">
        <label className="dialog-field grow">
          Folder for the notes
          <input value={opts.folder} spellCheck={false} onChange={(e) => set({ folder: e.target.value })} />
        </label>
        {file?.kind === 'text' ? (
          <label className="dialog-field grow">
            Deck for rows without one
            <input value={opts.deck ?? ''} placeholder="Default" onChange={(e) => set({ deck: e.target.value })} />
          </label>
        ) : null}
      </div>
      <label className="dialog-field">
        Simple cards
        <Select
          aria-label="Simple cards"
          value={opts.layout}
          options={[
            { value: 'lines', label: 'As card lines, one note per deck' },
            { value: 'notes', label: 'As a note each' },
          ]}
          onChange={(e) => set({ layout: e.target.value as CardsImportOptions['layout'] })}
        />
      </label>
      <p className="muted small">Basic, reversed and cloze cards fit on one line each. Other note types always become a note each, with a card type made from their templates.</p>
      {file?.kind !== 'text' ? <LabeledToggle label="Bring review history and due dates" checked={opts.scheduling} onChange={(v) => set({ scheduling: v })} /> : null}
      <LabeledToggle label="Leave out cards whose front is already in the deck" checked={opts.duplicates === 'skip'} onChange={(v) => set({ duplicates: v ? 'skip' : 'keep' })} />
      <div className="dialog-actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!file || busy || !opts.folder.trim()} onClick={() => void run()}>
          {busy ? 'Importing…' : 'Import'}
        </Button>
      </div>
    </Overlay>
  );
}

function deckPaths(nodes: DeckNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    out.push(n.path);
    deckPaths(n.children, out);
  }
  return out;
}

function ExportDialog({ query, onClose }: { query?: string; onClose: () => void }) {
  const [format, setFormat] = useState<'apkg' | 'csv'>('apkg');
  const [decks, setDecks] = useState<string[]>([]);
  const [scope, setScope] = useState<string>(query ? 'search' : 'all');
  const [search, setSearch] = useState(query ?? '');
  const [scheduling, setScheduling] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api()
      .review.decks()
      .then((d) => setDecks(deckPaths(d)))
      .catch(() => setDecks([]));
  }, []);

  const deck = scope.startsWith('deck:') ? scope.slice(5) : '';
  const q = scope === 'search' ? search.trim() : deck ? `deck:"${deck}"` : '';
  const run = async () => {
    setBusy(true);
    try {
      const name = deck ? deck.split('/').pop()! : (getState().hive?.info.name ?? 'Flashcards');
      const res = await api().review.exportCards({ format, query: q, scheduling, name });
      if (!res) return;
      onClose();
      const file = res.path.split(/[\\/]/).pop();
      const extra = [res.media ? plural(res.media, 'picture or sound', 'pictures and sounds') : '', res.skipped ? `${plural(res.skipped, 'image occlusion card')} left out` : ''].filter(Boolean).join('; ');
      toast({ tone: 'success', title: `Exported ${plural(res.cards, 'card')} to ${file}`, body: extra || undefined }, 5000);
    } catch (e) {
      errorToast("Couldn't export the cards", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay label="Export flashcards" onClose={onClose}>
      <h2>Export flashcards</h2>
      <p>Write cards to a file Anki, AnkiDroid or AnkiMobile can import. Your notes don't change.</p>
      <div className="dialog-row">
        <label className="dialog-field grow">
          Format
          <Select
            aria-label="Format"
            value={format}
            options={[
              { value: 'apkg', label: 'Anki deck (.apkg)' },
              { value: 'csv', label: 'Text for Anki (.txt, tab-separated)' },
            ]}
            onChange={(e) => setFormat(e.target.value as 'apkg' | 'csv')}
          />
        </label>
        <label className="dialog-field grow">
          Cards
          <Select
            aria-label="Cards"
            value={scope}
            options={[{ value: 'all', label: 'Every card' }, ...decks.map((d) => ({ value: `deck:${d}`, label: `Deck: ${d.split('/').join(' › ')}` })), { value: 'search', label: 'Cards a search finds' }]}
            onChange={(e) => setScope(e.target.value)}
          />
        </label>
      </div>
      {scope === 'search' ? (
        <label className="dialog-field">
          Search
          <input value={search} spellCheck={false} placeholder="deck:Spanish tag:verbs" onChange={(e) => setSearch(e.target.value)} />
        </label>
      ) : null}
      {format === 'apkg' ? (
        <LabeledToggle label="Include review history and due dates" checked={scheduling} onChange={setScheduling} />
      ) : (
        <p className="muted small">Text files hold the front, back, deck and tags of each card, without pictures, sounds or history.</p>
      )}
      <div className="dialog-actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || (scope === 'search' && !search.trim())} onClick={() => void run()}>
          {busy ? 'Exporting…' : 'Export…'}
        </Button>
      </div>
    </Overlay>
  );
}
