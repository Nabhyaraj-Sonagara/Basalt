import { useEffect, useState } from 'react';
import { Button, EmptyState } from '@basalt/ui';
import { FLAGS, formatInterval, type CardInfo, type HistoryItem } from '@basalt/core/browser';
import { api, openCards, openPath } from '../lib/actions';
import { useStore } from '../lib/store';
import { plainCard } from './CardsView';

const RATING = ['', 'Again', 'Hard', 'Good', 'Easy'];
const STATE: Record<CardInfo['state'], string> = { new: 'New', learning: 'Learning', review: 'Review', relearning: 'Relearning' };

const date = (t?: number | null) => (t ? new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
const pct = (x: number | null) => (x == null ? '—' : `${Math.round(x * 100)}%`);

function historyLabel(h: HistoryItem): string {
  if ('manual' in h) return h.manual === 'due' ? 'Due date set' : h.manual === 'forget' ? 'Forgotten' : 'Repositioned';
  return RATING[h.r];
}

/** The Card info panel: the card being studied, or the one selected in the browser. */
export function CardInfoPanel() {
  const id = useStore((s) => s.focusCard);
  const [info, setInfo] = useState<CardInfo | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => api().review.onChange(() => setVersion((v) => v + 1)), []);
  useEffect(() => {
    let live = true;
    if (!id) setInfo(null);
    else void api().review.cardInfo(id).then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, [id, version]);

  if (!id || !info)
    return (
      <EmptyState compact icon="info" title="No card selected">
        Study a deck or select a card in the cards browser to see its schedule and history.
      </EmptyState>
    );
  const status = [info.suspended && 'Suspended', info.buried && 'Buried', info.leech && 'Leech', info.marked && 'Marked'].filter(Boolean).join(', ');
  return (
    <div className="card-info">
      <div className="card-info-face">
        <div className="card-info-q">{plainCard(info.card.front)}</div>
        <div className="card-info-a">{plainCard(info.card.back)}</div>
      </div>
      <dl className="card-info-list">
        <dt>Deck</dt>
        <dd>{info.card.deck.replace(/\//g, ' / ')}</dd>
        <dt>Options</dt>
        <dd>{info.preset}</dd>
        <dt>State</dt>
        <dd>{STATE[info.state]}</dd>
        {status ? (
          <>
            <dt>Status</dt>
            <dd>{status}</dd>
          </>
        ) : null}
        {info.flag ? (
          <>
            <dt>Flag</dt>
            <dd>
              <span className={`flag-chip flag-${info.flag}`}>{FLAGS[info.flag]}</span>
            </dd>
          </>
        ) : null}
        <dt>Due</dt>
        <dd>{info.state === 'new' ? (info.pos != null ? `New, position ${info.pos + 1}` : 'New') : date(info.due)}</dd>
        <dt>Interval</dt>
        <dd>{info.state === 'new' ? '—' : formatInterval(info.interval * 86400000)}</dd>
        <dt>Stability</dt>
        <dd>{info.stability == null ? '—' : formatInterval(info.stability * 86400000)}</dd>
        <dt>Difficulty</dt>
        <dd>{info.difficulty == null ? '—' : pct((info.difficulty - 1) / 9)}</dd>
        <dt>Recall now</dt>
        <dd>{pct(info.retrievability)}</dd>
        <dt>Reviews</dt>
        <dd>{info.reps}</dd>
        <dt>Lapses</dt>
        <dd>{info.lapses}</dd>
        <dt>First review</dt>
        <dd>{date(info.introduced)}</dd>
        <dt>Latest review</dt>
        <dd>{date(info.lastReview)}</dd>
      </dl>
      <div className="card-info-actions">
        <Button size="sm" variant="secondary" onClick={() => openPath(info.card.notePath, { newTab: true, line: info.card.line })}>
          Open note
        </Button>
        <Button size="sm" variant="quiet" onClick={() => openCards(`path:"${info.card.notePath}"`)}>
          Cards in this note
        </Button>
      </div>
      <h3 className="card-info-h">History</h3>
      {info.history.length ? (
        <table className="card-history">
          <thead>
            <tr>
              <th>Date</th>
              <th>Answer</th>
              <th className="num">Interval</th>
              <th className="num">Time</th>
            </tr>
          </thead>
          <tbody>
            {[...info.history].reverse().map((h, i) => (
              <tr key={`${h.t}-${i}`} className={'r' in h && h.r === 1 ? 'again' : undefined}>
                <td>{new Date(h.t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                <td>{historyLabel(h)}</td>
                <td className="num">{'ivl' in h ? formatInterval(h.ivl * 86400000) : ''}</td>
                <td className="num">{'ms' in h && h.ms ? `${Math.round(h.ms / 1000)}s` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Not reviewed yet.</p>
      )}
    </div>
  );
}
