import { useEffect, useMemo, useRef, useState, type MouseEvent as RMouseEvent } from 'react';
import { Button, EmptyState, SearchField, Select } from '@basalt/ui';
import { FLAGS, formatInterval, type CardRow, type FlagNumber } from '@basalt/core/browser';
import { api, errorToast, openPath, scheduleWorkspaceSave, showCardInfo } from '../lib/actions';
import { setState, toast, updateTab, useStore, type Tab } from '../lib/store';
import { CARD_TOOLS, CardToolsDialog, type CardTool } from './CardToolsDialog';

/** Card text without Markdown and cloze markup, for one table cell. */
export function plainCard(md: string): string {
  return md
    .replace(/<[^>]+>/g, '')
    .replace(/!?\[\[([^\]|]+)(\|([^\]]+))?\]\]/g, (_, a, _b, c) => c ?? a)
    .replace(/[*_`~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

type SortKey = 'front' | 'back' | 'deck' | 'due' | 'interval' | 'reps' | 'lapses' | 'note' | 'difficulty';

const COLUMNS: { key: SortKey; label: string; num?: boolean }[] = [
  { key: 'front', label: 'Question' },
  { key: 'back', label: 'Answer' },
  { key: 'deck', label: 'Deck' },
  { key: 'due', label: 'Due', num: true },
  { key: 'interval', label: 'Interval', num: true },
  { key: 'difficulty', label: 'Difficulty', num: true },
  { key: 'reps', label: 'Reviews', num: true },
  { key: 'lapses', label: 'Lapses', num: true },
  { key: 'note', label: 'Note' },
];

function dueText(r: CardRow, now: number): string {
  if (r.suspended) return 'Suspended';
  if (r.due == null) return r.pos != null ? `New #${r.pos + 1}` : 'New';
  const days = Math.round((r.due - now) / 86400000);
  if (r.due <= now) return days <= -1 ? `${-days}d overdue` : 'Now';
  return days < 1 ? 'Today' : new Date(r.due).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: days > 300 ? 'numeric' : undefined });
}

function sortValue(r: CardRow, k: SortKey): string | number {
  switch (k) {
    case 'front':
      return plainCard(r.front).toLowerCase();
    case 'back':
      return plainCard(r.back).toLowerCase();
    case 'deck':
      return r.deck.toLowerCase();
    case 'due':
      return r.suspended ? Number.MAX_SAFE_INTEGER : (r.due ?? Number.MAX_SAFE_INTEGER - 1);
    case 'note':
      return r.noteTitle.toLowerCase();
    case 'difficulty':
      return r.difficulty ?? -1;
    default:
      return r[k];
  }
}

/** Prompts for text with the shared prompt dialog. */
function ask(title: string, label: string, value: string, confirm: string, run: (v: string) => Promise<unknown>) {
  setState({
    prompt: {
      title,
      label,
      value,
      confirm,
      onSubmit: (v) => void run(v).catch((e) => errorToast(`Couldn't ${confirm.toLowerCase()}`, e)),
    },
  });
}

export function CardsView({ tab, paneId }: { tab: Tab; paneId: string }) {
  const [rows, setRows] = useState<CardRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState(tab.query ?? '');
  const [tool, setTool] = useState<CardTool | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'note', desc: false });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [version, setVersion] = useState(0);
  const anchor = useRef<string | null>(null);
  const focusCard = useStore((s) => s.focusCard);

  // A search from elsewhere (a link, or the deck list) replaces this one.
  const [seenQuery, setSeenQuery] = useState(tab.query);
  if (tab.query !== seenQuery) {
    setSeenQuery(tab.query);
    if (tab.query != null && tab.query !== query) setQuery(tab.query);
  }

  useEffect(() => api().review.onChange(() => setVersion((v) => v + 1)), []);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api()
        .review.rows(query)
        .then((r) => {
          if (!live) return;
          setRows(r);
          setLoaded(true);
          // Keep the selection to cards that still match (ids change when a card gets its block id).
          setSelected((sel) => new Set([...sel].filter((id) => r.some((x) => x.id === id))));
        })
        .catch(() => live && setRows([]));
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, version]);

  const sorted = useMemo(() => {
    const out = [...rows];
    out.sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      return (sort.desc ? -c : c) || a.notePath.localeCompare(b.notePath) || a.line - b.line || a.ord - b.ord;
    });
    return out;
  }, [rows, sort]);

  const ids = [...selected];
  const chosen = rows.filter((r) => selected.has(r.id));
  const now = Date.now();

  const click = (e: RMouseEvent, r: CardRow) => {
    if (e.shiftKey && anchor.current) {
      const a = sorted.findIndex((x) => x.id === anchor.current);
      const b = sorted.findIndex((x) => x.id === r.id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setSelected(new Set(sorted.slice(lo, hi + 1).map((x) => x.id)));
    } else if (e.metaKey || e.ctrlKey) {
      setSelected((s) => {
        const n = new Set(s);
        if (n.has(r.id)) n.delete(r.id);
        else n.add(r.id);
        return n;
      });
      anchor.current = r.id;
    } else {
      setSelected(new Set([r.id]));
      anchor.current = r.id;
    }
    setState({ focusCard: r.id });
  };

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      errorToast(`Couldn't ${label}`, e);
    }
  };
  const allSuspended = chosen.length > 0 && chosen.every((r) => r.suspended);
  const allBuried = chosen.length > 0 && chosen.every((r) => r.buried);
  const plural = (n: number) => `${n} card${n === 1 ? '' : 's'}`;

  return (
    <div className="table-view cards-view">
      <div className="view-toolbar">
        <SearchField
          aria-label="Search cards"
          placeholder="Search cards, e.g. deck:French is:due flag:1 prop:lapses>3"
          value={query}
          shortcut={null}
          onChange={(e) => {
            setQuery(e.target.value);
            updateTab(paneId, tab.id, { query: e.target.value });
            scheduleWorkspaceSave();
          }}
        />
        <span className="muted">{plural(rows.length)}</span>
        <Select aria-label="Card tools" value="" onChange={(e) => e.target.value && setTool(e.target.value as CardTool)} options={[{ value: '', label: 'Tools…' }, ...CARD_TOOLS]} />
      </div>
      {tool ? <CardToolsDialog tool={tool} query={query} onClose={() => setTool(null)} /> : null}
      {chosen.length ? (
        <div className="cards-actions" role="toolbar" aria-label="Selected cards">
          <span className="cards-selected">{plural(chosen.length)} selected</span>
          <Button size="sm" variant="secondary" onClick={() => run('change the cards', () => (allSuspended ? api().review.unsuspend(ids) : api().review.suspend(ids)))}>
            {allSuspended ? 'Unsuspend' : 'Suspend'}
          </Button>
          {allBuried ? (
            <Button size="sm" variant="secondary" onClick={() => run('unbury the cards', () => api().review.unbury(ids))}>
              Unbury
            </Button>
          ) : null}
          <Select
            aria-label="Flag"
            value=""
            onChange={(e) => {
              const f = Number(e.target.value) as FlagNumber;
              void run('flag the cards', () => api().review.flag(ids, f));
            }}
            options={[{ value: '', label: 'Flag…' }, ...FLAGS.map((name, i) => ({ value: String(i), label: i ? `${i} ${name}` : 'No flag' }))]}
          />
          <Button size="sm" variant="secondary" onClick={() => run('mark the notes', async () => toast({ tone: 'neutral', title: (await api().review.mark(ids)) ? 'Marked' : 'Unmarked' }))}>
            Mark
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              ask('Set due date', 'Days from today: 0 is today, 1-7 spreads cards over a week, ! also sets the interval', '0', 'Set due date', (v) => api().review.setDue(ids, v))
            }
          >
            Set due…
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              setState({
                prompt: {
                  title: `Forget ${plural(chosen.length)}?`,
                  label: '',
                  value: '',
                  confirm: 'Forget',
                  danger: true,
                  message: 'They become new cards again. Their review history is kept.',
                  onSubmit: () => void run('forget the cards', () => api().review.forget(ids, false)),
                },
              })
            }
          >
            Forget…
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!chosen.every((r) => r.state === 'new')}
            title="Only new cards can be repositioned"
            onClick={() =>
              ask('Reposition new cards', 'Start position (they are studied in this order, before other new cards)', '1', 'Reposition', (v) => {
                const ordered = sorted.filter((r) => selected.has(r.id)).map((r) => r.id);
                return api().review.reposition(ordered, Math.max(0, (Number(v) || 1) - 1), 1);
              })
            }
          >
            Reposition…
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              ask('Change deck', 'Deck (sets deck: on the notes, so all their cards move)', chosen[0]?.deck ?? '', 'Change deck', async (v) => {
                const n = await api().review.changeDeck(ids, v);
                toast({ tone: 'success', title: `Moved ${n} note${n === 1 ? '' : 's'} to ${v}` });
              })
            }
          >
            Change deck…
          </Button>
          <Button size="sm" variant="quiet" onClick={() => chosen[0] && showCardInfo(chosen[0].id)}>
            Card info
          </Button>
        </div>
      ) : null}
      <div className="table-scroll">
        <table className="props-table cards-table" aria-multiselectable="true">
          <thead>
            <tr>
              <th className="cards-check">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={rows.length > 0 && selected.size === rows.length}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                />
              </th>
              {COLUMNS.map((c) => (
                <th key={c.key} className={c.num ? 'num' : undefined} aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                  <button onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : false }))}>
                    {c.label}
                    {sort.key === c.key ? (sort.desc ? ' ↓' : ' ↑') : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr
                key={r.id}
                aria-selected={selected.has(r.id)}
                className={`card-row${selected.has(r.id) ? ' selected' : ''}${r.suspended ? ' suspended' : ''}${r.flag ? ` flag-${r.flag}` : ''}${focusCard === r.id ? ' focused' : ''}`}
                onClick={(e) => click(e, r)}
                onDoubleClick={() => openPath(r.notePath, { newTab: true, line: r.line })}
              >
                <td className="cards-check" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={`Select ${plainCard(r.front)}`}
                    checked={selected.has(r.id)}
                    onChange={() => {
                      setSelected((s) => {
                        const n = new Set(s);
                        if (n.has(r.id)) n.delete(r.id);
                        else n.add(r.id);
                        return n;
                      });
                      anchor.current = r.id;
                    }}
                  />
                </td>
                <td className="cards-text">
                  {r.flag ? <span className={`flag-chip flag-${r.flag}`}>{FLAGS[r.flag]}</span> : null}
                  {r.marked ? <span className="state-chip">Marked</span> : null}
                  {r.leech ? <span className="state-chip">Leech</span> : null}
                  {plainCard(r.front)}
                </td>
                <td className="cards-text">{plainCard(r.back)}</td>
                <td>{r.deck.replace(/\//g, ' / ')}</td>
                <td className="num">{dueText(r, now)}</td>
                <td className="num">{r.state === 'new' ? '' : formatInterval(r.interval * 86400000)}</td>
                <td className="num">{r.difficulty == null ? '' : `${Math.round(((r.difficulty - 1) / 9) * 100)}%`}</td>
                <td className="num">{r.reps}</td>
                <td className="num">{r.lapses}</td>
                <td>
                  <a
                    href="#"
                    className="bs-link bs-link-internal"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openPath(r.notePath, { newTab: true, line: r.line });
                    }}
                  >
                    {r.noteTitle}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {loaded && !rows.length ? (
          <EmptyState compact icon="task" title={query.trim() ? 'No cards match' : 'No flashcards yet'}>
            {query.trim() ? 'Try is:due, deck:Name, flag:1 or a word from the card.' : 'Tag a note #cards and write a card like Question :: Answer.'}
          </EmptyState>
        ) : null}
      </div>
    </div>
  );
}
