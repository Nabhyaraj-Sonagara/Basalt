import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, EmptyState, Kbd } from '@basalt/ui';
import { formatInterval, type DeckNode, type ReviewRating, type StudyStep } from '@basalt/core/browser';
import { api, createNote, errorToast, openLink, openPath } from '../lib/actions';
import { hydrate, renderNoteHtml } from '../lib/render';
import { getState, toast } from '../lib/store';

const RATINGS: { r: ReviewRating; label: string }[] = [
  { r: 1, label: 'Again' },
  { r: 2, label: 'Hard' },
  { r: 3, label: 'Good' },
  { r: 4, label: 'Easy' },
];

const SAMPLE = `---
tags: [cards]
---
# Flashcards

Write a card on one line with \`::\`. Use \`:::\` to also make the reverse card.

The capital of France :: Paris
Bonjour ::: Hello

For a longer answer, put a line with only \`?\` between question and answer:

What are the three primary colours?
?
Red, yellow and blue

Hide words with clozes: {{c1::Canberra}} is the capital of {{c2::Australia}}.
`;

/** Markdown rendered like a note, with links that open. */
function CardFace({ markdown, notePath, className }: { markdown: string; notePath: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    ref.current.innerHTML = renderNoteHtml(markdown, notePath);
    void hydrate(ref.current, notePath);
  }, [markdown, notePath]);
  return (
    <div
      ref={ref}
      className={`prose card-face ${className ?? ''}`}
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>('a[data-target], a[data-external]');
        if (!link) return;
        e.preventDefault();
        if (link.dataset.external) void api().app.openExternal(link.dataset.external);
        else void openLink(link.dataset.target ?? '', link.dataset.subpath || undefined, notePath, { newTab: true });
      }}
    />
  );
}

function Counts({ c, active }: { c: { new: number; learn: number; due: number }; active?: 'new' | 'learn' | 'due' }) {
  return (
    <span className="review-counts">
      <span className={`count-new${active === 'new' ? ' on' : ''}`}>{c.new} new</span>
      <span className={`count-learn${active === 'learn' ? ' on' : ''}`}>{c.learn} learning</span>
      <span className={`count-due${active === 'due' ? ' on' : ''}`}>{c.due} due</span>
    </span>
  );
}

function DeckRows({ decks, depth, open }: { decks: DeckNode[]; depth: number; open: (d: DeckNode) => void }) {
  return (
    <>
      {decks.map((d) => (
        <div key={d.path} className="deck-group">
          <button className="deck-row" style={{ paddingLeft: `calc(var(--space-3) + ${depth * 18}px)` }} onClick={() => open(d)}>
            <span className="deck-name">{d.name}</span>
            <span className="deck-num count-new">{d.new}</span>
            <span className="deck-num count-learn">{d.learn}</span>
            <span className="deck-num count-due">{d.due}</span>
          </button>
          {d.children.length ? <DeckRows decks={d.children} depth={depth + 1} open={open} /> : null}
        </div>
      ))}
    </>
  );
}

function flatten(decks: DeckNode[]): DeckNode[] {
  return decks.flatMap((d) => [d, ...flatten(d.children)]);
}

/** A row of hexagons that fill with honey as the session goes. */
function HexProgress({ done, left }: { done: number; left: number }) {
  const total = done + left;
  if (!total) return null;
  const cells = Math.min(24, total);
  const filled = Math.round((done / total) * cells);
  return (
    <div className="hex-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={`${done} of ${total} cards`}>
      {Array.from({ length: cells }, (_, i) => (
        <span key={i} className={i < filled ? 'on' : ''} />
      ))}
    </div>
  );
}

export function ReviewView({ isActive }: { isActive: boolean }) {
  const [decks, setDecks] = useState<DeckNode[] | null>(null);
  const [deck, setDeck] = useState<string | null>(null);
  const [studying, setStudying] = useState(false);
  const [step, setStep] = useState<StudyStep | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [done, setDone] = useState(0);
  const [busy, setBusy] = useState(false);
  const shownAt = useRef(Date.now());

  const loadDecks = useCallback(() => void api().review.decks().then(setDecks).catch((e) => errorToast("Couldn't load flashcards", e)), []);
  const loadNext = useCallback(
    async (d: string) => {
      const s = await api().review.next(d);
      setStep(s);
      setRevealed(false);
      shownAt.current = Date.now();
    },
    [],
  );

  useEffect(() => {
    loadDecks();
    return api().review.onChange(() => {
      loadDecks();
    });
  }, [loadDecks]);

  // While nothing is due, look again now and then: learning cards come due within minutes.
  useEffect(() => {
    if (!studying || step?.card || deck === null) return;
    const t = setInterval(() => void loadNext(deck), 30000);
    return () => clearInterval(t);
  }, [studying, step, deck, loadNext]);

  const start = (d: string) => {
    setDeck(d);
    setStudying(true);
    setDone(0);
    void loadNext(d).catch((e) => errorToast("Couldn't start studying", e));
  };

  const card = step?.card ?? null;

  const answer = async (r: ReviewRating) => {
    if (!card || !revealed || busy || deck === null) return;
    setBusy(true);
    try {
      await api().review.answer(card.card.id, r, Date.now() - shownAt.current);
      setDone((n) => n + 1);
      await loadNext(deck);
    } catch (e) {
      errorToast("Couldn't save the answer", e);
    } finally {
      setBusy(false);
    }
  };

  const act = async (kind: 'bury' | 'suspend') => {
    if (!card || deck === null) return;
    await api().review[kind](card.card.id);
    toast({ tone: 'neutral', title: kind === 'bury' ? 'Buried until tomorrow' : 'Card suspended', body: 'Undo with U.' }, 2500);
    await loadNext(deck);
  };

  const undo = async () => {
    if (deck === null) return;
    const id = await api().review.undo();
    if (!id) return;
    setDone((n) => Math.max(0, n - 1));
    await loadNext(deck);
  };

  const openSource = () => card && openPath(card.card.notePath, { newTab: true, line: card.card.line });

  // Keyboard: Space shows the answer (or answers Good), 1–4 answer, U undoes, - buries, @ suspends, E opens the note.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    if (!studying) return;
    const s = getState();
    if (s.palette || s.settingsOpen) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void undo();
      }
      return;
    }
    if (e.key === ' ' || e.key === 'Enter') {
      if (!card) return;
      e.preventDefault();
      if (!revealed) setRevealed(true);
      else void answer(3);
    } else if (/^[1-4]$/.test(e.key) && revealed) {
      e.preventDefault();
      void answer(Number(e.key) as ReviewRating);
    } else if (e.key === 'u' || e.key === 'U') void undo();
    else if (e.key === '-') void act('bury');
    else if (e.key === '@') void act('suspend');
    else if (e.key === 'e' || e.key === 'E') openSource();
  };
  useEffect(() => {
    if (!isActive) return;
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [isActive]);

  if (!decks) return <div className="review" />;

  if (!decks.length) {
    return (
      <div className="review review-empty">
        <EmptyState
          title="No flashcards yet"
          icon="highlight"
          pattern
          actions={
            <Button
              variant="primary"
              icon="new-note"
              onClick={async () => {
                const p = await createNote('Flashcards', { text: SAMPLE });
                if (p) openPath(p, { newTab: true });
              }}
            >
              Create a flashcards note
            </Button>
          }
        >
          Tag a note <code>#cards</code> and write cards in it: <code>Question :: Answer</code>, or clozes like <code>{'{{c1::hidden}}'}</code>.
        </EmptyState>
      </div>
    );
  }

  if (!studying || deck === null) {
    const all = flatten(decks);
    const total = all.filter((d) => !d.path.includes('/')).reduce((n, d) => ({ new: n.new + d.new, learn: n.learn + d.learn, due: n.due + d.due }), { new: 0, learn: 0, due: 0 });
    const chosen = deck !== null ? all.find((d) => d.path === deck) : null;
    return (
      <div className="review">
        <div className="review-inner">
          <header className="review-head">
            <h1>Flashcards</h1>
            <Counts c={total} />
          </header>
          <div className="deck-list" role="list">
            <div className="deck-row deck-header" aria-hidden="true">
              <span className="deck-name">Deck</span>
              <span className="deck-num">New</span>
              <span className="deck-num">Learn</span>
              <span className="deck-num">Due</span>
            </div>
            <DeckRows decks={decks} depth={0} open={(d) => setDeck(d.path)} />
          </div>
          {chosen ? (
            <section className="deck-overview" aria-label={`Deck ${chosen.path}`}>
              <h2>{chosen.path.replace(/\//g, ' / ')}</h2>
              <p className="muted">
                {chosen.total} card{chosen.total === 1 ? '' : 's'}. Today: <Counts c={chosen} />
              </p>
              <Button variant="primary" disabled={!chosen.new && !chosen.learn && !chosen.due} onClick={() => start(chosen.path)}>
                Study {chosen.name}
              </Button>
            </section>
          ) : (
            <div className="review-actions">
              <Button variant="primary" disabled={!total.new && !total.learn && !total.due} onClick={() => start('')}>
                Study all decks
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const counts = step?.counts ?? { new: 0, learn: 0, due: 0 };
  const left = counts.new + counts.learn + counts.due;
  const active = card ? (card.state === 'new' ? 'new' : card.state === 'review' ? 'due' : 'learn') : undefined;
  const back = () => {
    setStudying(false);
    setStep(null);
    loadDecks();
  };

  return (
    <div className="review">
      <div className="review-inner study">
        <header className="study-head">
          <Button size="sm" variant="quiet" onClick={back}>
            ← Decks
          </Button>
          <span className="study-deck">{deck ? deck.replace(/\//g, ' / ') : 'All decks'}</span>
          <Counts c={counts} active={active} />
          <Button size="sm" variant="quiet" disabled={!step?.canUndo} onClick={() => void undo()}>
            Undo <Kbd>U</Kbd>
          </Button>
        </header>
        <HexProgress done={done} left={left} />
        {card ? (
          <>
            <article className="study-card" aria-live="polite">
              <CardFace markdown={card.card.front} notePath={card.card.notePath} className="card-front" />
              {revealed ? (
                <>
                  <hr className="card-divider" />
                  <CardFace markdown={card.card.back} notePath={card.card.notePath} className="card-back" />
                </>
              ) : null}
            </article>
            <footer className="study-foot">
              {revealed ? (
                <div className="answer-buttons" role="group" aria-label="How well did you remember?">
                  {RATINGS.map(({ r, label }) => (
                    <button key={r} className={`answer-btn answer-${r}`} disabled={busy} onClick={() => void answer(r)}>
                      <span className="answer-ivl">{formatInterval(card.next[r] - Date.now())}</span>
                      <span className="answer-label">{label}</span>
                      <Kbd>{r}</Kbd>
                    </button>
                  ))}
                </div>
              ) : (
                <Button variant="primary" onClick={() => setRevealed(true)}>
                  Show answer <Kbd>Space</Kbd>
                </Button>
              )}
              <div className="study-more">
                <button className="link-btn" onClick={openSource}>
                  Open in note <Kbd>E</Kbd>
                </button>
                <button className="link-btn" onClick={() => void act('bury')}>
                  Bury <Kbd>-</Kbd>
                </button>
                <button className="link-btn" onClick={() => void act('suspend')}>
                  Suspend <Kbd>@</Kbd>
                </button>
              </div>
            </footer>
          </>
        ) : (
          <div className="study-done">
            <EmptyState
              title="All caught up"
              icon="task"
              actions={
                <Button variant="secondary" onClick={back}>
                  Back to decks
                </Button>
              }
            >
              {counts.learn
                ? `${counts.learn} card${counts.learn === 1 ? ' is' : 's are'} still being learned today. They'll come back here when they're due.`
                : done
                  ? `You studied ${done} card${done === 1 ? '' : 's'}. Nothing else is due today.`
                  : 'Nothing is due in this deck today.'}
            </EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}
