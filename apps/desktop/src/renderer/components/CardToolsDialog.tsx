import { useEffect, useState } from 'react';
import { Button } from '@basalt/ui';
import type { DuplicateGroup, EmptyCard, FindReplaceResult, MediaReport } from '../../shared/api';
import { api, errorToast, openPath } from '../lib/actions';
import { toast } from '../lib/store';
import { LabeledToggle } from './LabeledToggle';

export type CardTool = 'replace' | 'duplicates' | 'media' | 'empty';

export const CARD_TOOLS: { value: CardTool; label: string }[] = [
  { value: 'replace', label: 'Find and replace…' },
  { value: 'duplicates', label: 'Find duplicates…' },
  { value: 'media', label: 'Check media…' },
  { value: 'empty', label: 'Empty cards…' },
];

const n = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

function Overlay({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <div className="dialog dialog-wide dialog-card-tools" role="dialog" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

/** A link to a place in a note; opens it in a new tab and closes the dialog. */
function Place({ path, line, onClose, children }: { path: string; line: number; onClose: () => void; children?: React.ReactNode }) {
  return (
    <button
      type="button"
      className="link-button tool-place"
      onClick={() => {
        onClose();
        openPath(path, { newTab: true, line });
      }}
    >
      {children ?? `${path.replace(/\.md$/i, '')}, line ${line + 1}`}
    </button>
  );
}

/** Upkeep for the cards in the browser: find and replace, duplicates, media, empty cards. */
export function CardToolsDialog({ tool, query, onClose }: { tool: CardTool; query: string; onClose: () => void }) {
  if (tool === 'replace') return <FindReplace query={query} onClose={onClose} />;
  if (tool === 'duplicates') return <Duplicates query={query} onClose={onClose} />;
  if (tool === 'media') return <Media onClose={onClose} />;
  return <Empty onClose={onClose} />;
}

function FindReplace({ query, onClose }: { query: string; onClose: () => void }) {
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [regex, setRegex] = useState(false);
  const [matchCase, setMatchCase] = useState(false);
  const [preview, setPreview] = useState<FindReplaceResult | null>(null);
  const [busy, setBusy] = useState(false);
  // A new search means a new preview.
  useEffect(() => setPreview(null), [find, regex, matchCase]);

  const req = { query, find, replace, regex, matchCase };
  const count = async () => {
    setBusy(true);
    try {
      setPreview(await api().review.findReplace({ ...req, dryRun: true }));
    } catch (e) {
      errorToast("Couldn't search the cards", e);
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    setBusy(true);
    try {
      const r = await api().review.findReplace(req);
      onClose();
      toast({ tone: 'success', title: `Replaced ${n(r.replacements, 'match', 'matches')} in ${n(r.notes.length, 'note')}` }, 5000);
    } catch (e) {
      errorToast("Couldn't replace the text", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay label="Find and replace in cards" onClose={onClose}>
      <h2>Find and replace in cards</h2>
      <p>
        Changes the text of {query.trim() ? <>the cards <code>{query.trim()}</code> finds</> : 'every card'}: card lines, and the fields of card type notes. Other text in your notes, block ids and
        field names stay as they are.
      </p>
      <div className="dialog-row">
        <label className="dialog-field grow">
          Find
          <input value={find} spellCheck={false} autoFocus onChange={(e) => setFind(e.target.value)} />
        </label>
        <label className="dialog-field grow">
          Replace with
          <input value={replace} spellCheck={false} onChange={(e) => setReplace(e.target.value)} />
        </label>
      </div>
      <div className="dialog-row">
        <LabeledToggle label="Match case" checked={matchCase} onChange={setMatchCase} />
        <LabeledToggle label="Regular expression" checked={regex} onChange={setRegex} />
      </div>
      {regex ? (
        <p className="muted small">
          Use <code>$1</code>, <code>$2</code>… in the replacement for the parts in parentheses.
        </p>
      ) : null}
      {preview ? (
        <p className="tool-result" role="status">
          {preview.replacements ? `${n(preview.replacements, 'match', 'matches')} in ${n(preview.notes.length, 'note')}.` : 'Nothing matches.'}
        </p>
      ) : null}
      <div className="dialog-actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        {preview?.replacements ? (
          <Button variant="primary" disabled={busy} onClick={() => void apply()}>
            Replace {n(preview.replacements, 'match', 'matches')}
          </Button>
        ) : (
          <Button variant="primary" disabled={busy || !find} onClick={() => void count()}>
            Find matches
          </Button>
        )}
      </div>
    </Overlay>
  );
}

function useLoad<T>(load: () => Promise<T>, what: string): T | null {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    load()
      .then((d) => live && setData(d))
      .catch((e) => errorToast(`Couldn't ${what}`, e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return data;
}

function Duplicates({ query, onClose }: { query: string; onClose: () => void }) {
  const groups = useLoad<DuplicateGroup[]>(() => api().review.duplicates(query), 'look for duplicates');
  return (
    <Overlay label="Duplicate cards" onClose={onClose}>
      <h2>Duplicate cards</h2>
      <p>Cards whose front is the same, ignoring case, spacing and formatting{query.trim() ? <>, among those <code>{query.trim()}</code> finds</> : ''}.</p>
      {groups === null ? (
        <p className="muted">Looking…</p>
      ) : groups.length ? (
        <ul className="tool-list" aria-label="Duplicates">
          {groups.map((g) => (
            <li key={g.front}>
              <strong>{g.front}</strong> <span className="muted">({g.cards.length})</span>
              <ul>
                {g.cards.map((c) => (
                  <li key={`${c.notePath}:${c.line}:${c.id}`}>
                    <Place path={c.notePath} line={c.line} onClose={onClose} /> <span className="muted">in {c.deck.split('/').join(' › ')}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tool-result">No duplicates.</p>
      )}
      <div className="dialog-actions">
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Overlay>
  );
}

function Media({ onClose }: { onClose: () => void }) {
  const report = useLoad<MediaReport>(() => api().review.checkMedia(), 'check the media');
  const [trashed, setTrashed] = useState(false);
  const trash = async () => {
    if (!report) return;
    try {
      for (const p of report.unused) await api().hive.trash(p);
      setTrashed(true);
      toast({ tone: 'success', title: `Moved ${n(report.unused.length, 'file')} to the trash` });
    } catch (e) {
      errorToast("Couldn't move the files", e);
    }
  };
  return (
    <Overlay label="Check media" onClose={onClose}>
      <h2>Check media</h2>
      <p>Pictures and sounds your cards use that can't be found, and imported Anki files (in Attachments/Anki) no note uses.</p>
      {report === null ? (
        <p className="muted">Checking…</p>
      ) : (
        <>
          <h3>Missing</h3>
          {report.missing.length ? (
            <ul className="tool-list" aria-label="Missing media">
              {report.missing.map((m) => (
                <li key={`${m.notePath}:${m.line}:${m.target}`}>
                  <code>{m.target}</code> in <Place path={m.notePath} line={m.line} onClose={onClose} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="tool-result">Every picture and sound is there.</p>
          )}
          <h3>Unused</h3>
          {report.unused.length && !trashed ? (
            <ul className="tool-list" aria-label="Unused media">
              {report.unused.map((p) => (
                <li key={p}>
                  <code>{p}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="tool-result">{trashed ? 'Moved to the trash.' : 'No unused files.'}</p>
          )}
        </>
      )}
      <div className="dialog-actions">
        {report?.unused.length && !trashed ? (
          <Button variant="secondary" onClick={() => void trash()}>
            Move {n(report.unused.length, 'unused file')} to the trash
          </Button>
        ) : null}
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Overlay>
  );
}

function Empty({ onClose }: { onClose: () => void }) {
  const cards = useLoad<EmptyCard[]>(() => api().review.emptyCards(), 'look for empty cards');
  return (
    <Overlay label="Empty cards" onClose={onClose}>
      <h2>Empty cards</h2>
      <p>
        Cards you've studied that their note no longer makes, because a field their front needs is now empty or a cloze number was taken out. They aren't shown for study. Their history is kept, so
        filling the field in again brings them back where they were.
      </p>
      {cards === null ? (
        <p className="muted">Looking…</p>
      ) : cards.length ? (
        <ul className="tool-list" aria-label="Empty cards">
          {cards.map((c) => (
            <li key={c.id}>
              <code>{c.id}</code> from <Place path={c.notePath} line={0} onClose={onClose}>{c.notePath.replace(/\.md$/i, '')}</Place> <span className="muted">({n(c.reviews, 'review')})</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tool-result">No empty cards.</p>
      )}
      <div className="dialog-actions">
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Overlay>
  );
}
