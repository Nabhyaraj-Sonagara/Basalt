import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, EmptyState, Kbd } from '@basalt/ui';
import { FLAGS, formatInterval, type DeckNode, type FlagNumber, type ReviewRating, type StudySession, type StudyStep } from '@basalt/core/browser';
import { api, createNote, errorToast, openCards, openLink, openPath, openStats, showCardInfo } from '../lib/actions';
import { formatHotkey } from '../lib/commands';
import { cardAnswered, scheduleWithPlugins } from '../lib/plugins';
import { getState, setState, toast, useStore } from '../lib/store';
import { CustomStudyDialog, DeckOptionsDialog, SessionDialog } from './ReviewDialogs';
import { StudyFace, stopSounds } from './StudyFace';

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

function Counts({ c, active }: { c: { new: number; learn: number; due: number }; active?: 'new' | 'learn' | 'due' }) {
  return (
    <span className="review-counts">
      <span className={`count-new${active === 'new' ? ' on' : ''}`}>{c.new} new</span>
      <span className={`count-learn${active === 'learn' ? ' on' : ''}`}>{c.learn} learning</span>
      <span className={`count-due${active === 'due' ? ' on' : ''}`}>{c.due} due</span>
    </span>
  );
}

function DeckRows({ decks, depth, open, selected }: { decks: DeckNode[]; depth: number; open: (d: DeckNode) => void; selected: string | null }) {
  return (
    <>
      {decks.map((d) => (
        <div key={d.path} className="deck-group">
          <button className={`deck-row${selected === d.path ? ' selected' : ''}`} aria-current={selected === d.path || undefined} style={{ paddingLeft: `calc(var(--space-3) + ${depth * 18}px)` }} onClick={() => open(d)}>
            <span className="deck-name">{d.name}</span>
            <span className="deck-num count-new">{d.new}</span>
            <span className="deck-num count-learn">{d.learn}</span>
            <span className="deck-num count-due">{d.due}</span>
          </button>
          {d.children.length ? <DeckRows decks={d.children} depth={depth + 1} open={open} selected={selected} /> : null}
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

/** Seconds on the current card, shown when the preset asks for a timer. */
function Timer({ since, max }: { since: number; max: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  const secs = Math.max(0, Math.floor((now - since) / 1000));
  const over = secs >= max;
  return (
    <span className={`study-timer${over ? ' over' : ''}`} aria-label={`${secs} seconds on this card`}>
      {Math.floor(Math.min(secs, max) / 60)}:{String(Math.min(secs, max) % 60).padStart(2, '0')}
    </span>
  );
}

type Dialog = { kind: 'options'; deck: string } | { kind: 'session'; session?: StudySession; deck?: string } | { kind: 'custom'; deck: string } | null;

export function ReviewView({ isActive }: { isActive: boolean }) {
  const [decks, setDecks] = useState<DeckNode[] | null>(null);
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [deck, setDeck] = useState<string | null>(null);
  /** What is being studied: a deck (`''` is every deck), or a study session. */
  const [source, setSource] = useState<{ deck: string } | { session: StudySession } | null>(null);
  const [step, setStep] = useState<StudyStep | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [done, setDone] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [replay, setReplay] = useState(0);
  /** Auto advance is on for this study run. */
  const [auto, setAuto] = useState(false);
  const shownAt = useRef(Date.now());
  const [shownSince, setShownSince] = useState(Date.now());
  const studying = source !== null;

  const loadDecks = useCallback(() => {
    void api().review.decks().then(setDecks).catch((e) => errorToast("Couldn't load flashcards", e));
    void api().review.sessions().then(setSessions).catch(() => {});
  }, []);
  const loadNext = useCallback(async (src: NonNullable<typeof source>) => {
    const s = 'session' in src ? await api().review.sessionNext(src.session.id) : await api().review.next(src.deck);
    stopSounds();
    setStep(s);
    setRevealed(false);
    setReplay(0);
    shownAt.current = Date.now();
    setShownSince(shownAt.current);
    if (s.card) setState({ focusCard: s.card.card.id });
  }, []);

  useEffect(() => {
    loadDecks();
    return api().review.onChange(() => {
      loadDecks();
    });
  }, [loadDecks]);

  // Another view asked for the deck list (after an import, say).
  const wantDeck = useStore((s) => s.reviewDeck);
  useEffect(() => {
    if (wantDeck === null) return;
    stopSounds();
    setSource(null);
    setStep(null);
    setDeck(wantDeck || null);
    loadDecks();
    setState({ reviewDeck: null });
  }, [wantDeck, loadDecks]);

  // While nothing is due, look again now and then: learning cards come due within minutes.
  useEffect(() => {
    if (!source || step?.card) return;
    const t = setInterval(() => void loadNext(source), 30000);
    return () => clearInterval(t);
  }, [source, step, loadNext]);

  const start = (src: NonNullable<typeof source>) => {
    setSource(src);
    setDone(0);
    setStep(null);
    void loadNext(src).catch((e) => errorToast("Couldn't start studying", e));
  };
  const startSession = async (session: StudySession) => {
    try {
      await api().review.rebuildSession(session.id);
      start({ session });
    } catch (e) {
      errorToast("Couldn't start the session", e);
    }
  };

  const card = step?.card ?? null;

  const answer = async (r: ReviewRating) => {
    if (!card || !revealed || busy || !source) return;
    setBusy(true);
    try {
      const ms = Date.now() - shownAt.current;
      // A plugin may move the card; the time it picks is logged with the answer.
      const due = await scheduleWithPlugins({
        card: card.card.id,
        deck: card.card.deck,
        rating: r,
        state: card.state,
        reps: card.reps,
        lapses: card.lapses,
        due: card.next[r],
        next: card.next,
      });
      const stable =
        'session' in source ? await api().review.sessionAnswer(source.session.id, card.card.id, r, ms, due) : await api().review.answer(card.card.id, r, ms, due);
      cardAnswered(stable, r, ms);
      setDone((n) => n + 1);
      await loadNext(source);
    } catch (e) {
      errorToast("Couldn't save the answer", e);
    } finally {
      setBusy(false);
    }
  };

  const act = async (kind: 'bury' | 'suspend', wholeNote = false) => {
    if (!card || !source) return;
    const ids = wholeNote ? await api().review.noteCards(card.card.id) : [card.card.id];
    await api().review[kind](ids);
    const what = wholeNote ? `${ids.length} card${ids.length === 1 ? '' : 's'} from this note` : 'Card';
    toast({ tone: 'neutral', title: kind === 'bury' ? `${what} buried until tomorrow` : `${what} suspended`, body: 'Undo with U.' }, 2500);
    await loadNext(source);
  };

  const flag = async (f: FlagNumber) => {
    if (!card || !source) return;
    const next = card.flag === f ? 0 : f;
    await api().review.flag([card.card.id], next as FlagNumber);
    setStep((s) => (s?.card ? { ...s, card: { ...s.card, flag: next as FlagNumber } } : s));
  };

  const mark = async () => {
    if (!card) return;
    const on = await api().review.mark([card.card.id]);
    setStep((s) => (s?.card ? { ...s, card: { ...s.card, marked: on } } : s));
    toast({ tone: 'neutral', title: on ? 'Marked' : 'Unmarked', body: on ? 'The note is tagged #marked.' : undefined }, 1800);
  };

  const undo = async () => {
    if (!source) return;
    const id = await api().review.undo();
    if (!id) return;
    setDone((n) => Math.max(0, n - 1));
    await loadNext(source);
  };

  const openSource = () => card && openPath(card.card.notePath, { newTab: true, line: card.card.line });

  const toggleAuto = () => {
    if (!auto && card && !card.autoAdvance.question && !card.autoAdvance.answer) {
      toast({ tone: 'neutral', title: 'Auto advance has no times set', body: 'Set them in the deck options, under Auto advance.' }, 3500);
      return;
    }
    setAuto((a) => !a);
  };

  // Auto advance: show the answer, then act, after the preset's times. Paused while a dialog is open.
  const latest = useRef({ answer, act });
  latest.current = { answer, act };
  useEffect(() => {
    if (!auto || !card || dialog || busy || !isActive) return;
    const { question, answer: onAnswer, action } = card.autoAdvance;
    const secs = revealed ? onAnswer : question;
    if (!secs) return;
    const t = setTimeout(() => {
      if (!revealed) setRevealed(true);
      else if (action === 'bury') void latest.current.act('bury');
      else void latest.current.answer(action === 'again' ? 1 : action === 'hard' ? 2 : 3);
    }, secs * 1000);
    return () => clearTimeout(t);
  }, [auto, card, revealed, dialog, busy, isActive]);

  // Keyboard: Space shows the answer (or answers Good), 1–4 answer, U undoes, - buries, @ suspends (= and ! for the
  // whole note), E opens the note, * marks, I shows card info, R replays sounds, Mod+1–6 flags.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    if (!studying || dialog) return;
    const s = getState();
    if (s.palette || s.settingsOpen || s.prompt) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void undo();
      } else if (/^Digit[0-6]$/.test(e.code) && card) {
        e.preventDefault();
        e.stopPropagation();
        void flag(Number(e.code.slice(5)) as FlagNumber);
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
    else if (e.key === '=') void act('bury', true);
    else if (e.key === '!') void act('suspend', true);
    else if ((e.key === 'r' || e.key === 'R') && card) setReplay((n) => n + 1);
    else if (e.key === '*') void mark();
    else if ((e.key === 'i' || e.key === 'I') && card) showCardInfo(card.card.id);
    else if (e.key === 'e' || e.key === 'E') openSource();
    else if (e.key === 'A' && e.shiftKey) toggleAuto();
  };
  useEffect(() => {
    if (!isActive) return;
    const on = (e: KeyboardEvent) => keys.current(e);
    // Capture, so Mod+digit reaches here before the app's own shortcuts.
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [isActive]);

  const dialogs =
    dialog?.kind === 'options' ? (
      <DeckOptionsDialog deck={dialog.deck} onClose={() => setDialog(null)} />
    ) : dialog?.kind === 'session' ? (
      <SessionDialog
        session={dialog.session}
        deck={dialog.deck}
        onClose={() => setDialog(null)}
        onSaved={(s) => {
          setDialog(null);
          loadDecks();
          if (!dialog.session) void startSession(s);
        }}
      />
    ) : dialog?.kind === 'custom' ? (
      <CustomStudyDialog
        deck={dialog.deck}
        onClose={() => {
          setDialog(null);
          loadDecks();
        }}
        onSession={(s) => {
          setDialog(null);
          loadDecks();
          start({ session: s });
        }}
      />
    ) : null;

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
          Tag a note <code>#cards</code> and write cards in it: <code>Question :: Answer</code>, or clozes like <code>{'{{c1::hidden}}'}</code>. Or open a note and run “Generate flashcards from this note”, or{' '}
          <button type="button" className="link-button" onClick={() => setState({ cardsTransfer: { mode: 'import' } })}>
            import an Anki deck
          </button>
          .
        </EmptyState>
      </div>
    );
  }

  if (!source) {
    const all = flatten(decks);
    const total = all.filter((d) => !d.path.includes('/')).reduce((n, d) => ({ new: n.new + d.new, learn: n.learn + d.learn, due: n.due + d.due }), { new: 0, learn: 0, due: 0 });
    const chosen = deck !== null ? all.find((d) => d.path === deck) : null;
    return (
      <div className="review">
        <div className="review-inner">
          <header className="review-head">
            <h1>Flashcards</h1>
            <Counts c={total} />
            <span className="review-links">
              <Button size="sm" variant="quiet" icon="search" onClick={() => openCards()}>
                Browse
              </Button>
              <Button size="sm" variant="quiet" icon="comb" onClick={() => openStats()}>
                Statistics
              </Button>
              <Button size="sm" variant="quiet" icon="new-note" onClick={() => setState({ addCard: {} })}>
                Add card
              </Button>
              <Button size="sm" variant="quiet" icon="new-note" onClick={() => setState({ cardsTransfer: { mode: 'import' } })}>
                Import
              </Button>
              <Button size="sm" variant="quiet" icon="external" onClick={() => setState({ cardsTransfer: { mode: 'export', query: deck ? `deck:"${deck}"` : undefined } })}>
                Export
              </Button>
            </span>
          </header>
          <div className="deck-list" role="list">
            <div className="deck-row deck-header" aria-hidden="true">
              <span className="deck-name">Deck</span>
              <span className="deck-num">New</span>
              <span className="deck-num">Learn</span>
              <span className="deck-num">Due</span>
            </div>
            <DeckRows decks={decks} depth={0} selected={deck} open={(d) => setDeck(d.path)} />
          </div>
          {chosen ? (
            <section className="deck-overview" aria-label={`Deck ${chosen.path}`}>
              <h2>{chosen.path.replace(/\//g, ' / ')}</h2>
              <p className="muted">
                {chosen.total} card{chosen.total === 1 ? '' : 's'}, {chosen.preset} options. Today: <Counts c={chosen} />
              </p>
              <div className="deck-actions">
                <Button variant="primary" disabled={!chosen.new && !chosen.learn && !chosen.due} onClick={() => start({ deck: chosen.path })}>
                  Study {chosen.name}
                </Button>
                <Button variant="secondary" onClick={() => setDialog({ kind: 'options', deck: chosen.path })}>
                  Options
                </Button>
                <Button variant="secondary" onClick={() => setDialog({ kind: 'custom', deck: chosen.path })}>
                  Custom study
                </Button>
                <Button variant="quiet" onClick={() => openCards(`deck:"${chosen.path}"`)}>
                  Browse
                </Button>
              </div>
            </section>
          ) : (
            <div className="review-actions">
              <Button variant="primary" disabled={!total.new && !total.learn && !total.due} onClick={() => start({ deck: '' })}>
                Study all decks
              </Button>
              <Button variant="secondary" onClick={() => setDialog({ kind: 'custom', deck: '' })}>
                Custom study
              </Button>
            </div>
          )}
          <section className="sessions" aria-label="Study sessions">
            <div className="sessions-head">
              <h2>Study sessions</h2>
              <Button size="sm" variant="secondary" icon="new-note" onClick={() => setDialog({ kind: 'session', deck: deck ?? undefined })}>
                New session
              </Button>
            </div>
            {sessions.length ? (
              <ul className="session-list">
                {sessions.map((s) => (
                  <li key={s.id} className="session-row">
                    <span className="session-main">
                      <span className="session-name">{s.name}</span>
                      <code className="session-search">{s.search}</code>
                    </span>
                    {!s.reschedule ? <span className="state-chip">Preview</span> : null}
                    <Button size="sm" variant="primary" onClick={() => void startSession(s)}>
                      Study
                    </Button>
                    <Button size="sm" variant="quiet" onClick={() => setDialog({ kind: 'session', session: s })}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      aria-label={`Delete ${s.name}`}
                      onClick={() =>
                        void api()
                          .review.deleteSession(s.id)
                          .then(loadDecks)
                          .catch((e) => errorToast("Couldn't delete the session", e))
                      }
                    >
                      Delete
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">Save a search to study cards across decks, like everything you forgot this week, without moving them.</p>
            )}
          </section>
        </div>
        {dialogs}
      </div>
    );
  }

  const counts = step?.counts ?? { new: 0, learn: 0, due: 0 };
  const left = counts.new + counts.learn + counts.due;
  const active = card ? (card.state === 'new' ? 'new' : card.state === 'review' ? 'due' : 'learn') : undefined;
  const back = () => {
    setSource(null);
    setStep(null);
    setAuto(false);
    loadDecks();
  };
  const title = 'session' in source ? source.session.name : source.deck ? source.deck.replace(/\//g, ' / ') : 'All decks';

  return (
    <div className="review">
      <div className="review-inner study">
        <header className="study-head">
          <Button size="sm" variant="quiet" onClick={back}>
            ← Decks
          </Button>
          <span className="study-deck">{title}</span>
          <Counts c={counts} active={active} />
          <Button size="sm" variant={auto ? 'secondary' : 'quiet'} aria-pressed={auto} onClick={toggleAuto} title="Auto advance (Shift+A)">
            {auto ? 'Auto advance on' : 'Auto advance'}
          </Button>
          <Button size="sm" variant="quiet" disabled={!step?.canUndo} onClick={() => void undo()}>
            Undo <Kbd>U</Kbd>
          </Button>
        </header>
        <HexProgress done={done} left={left} />
        {card ? (
          <>
            <article className={`study-card${card.flag ? ` flag-${card.flag}` : ''}`} aria-live="polite">
              <div className="study-card-meta">
                {card.flag ? <span className={`flag-chip flag-${card.flag}`}>{FLAGS[card.flag]} flag</span> : null}
                {card.marked ? <span className="state-chip marked">Marked</span> : null}
                {card.showTimer ? <Timer since={shownSince} max={card.maxAnswerSecs} /> : null}
              </div>
              <StudyFace card={card} revealed={revealed} onReveal={() => setRevealed(true)} replay={replay} />
            </article>
            <footer className="study-foot">
              {revealed ? (
                <div className="answer-buttons" role="group" aria-label="How well did you remember?">
                  {RATINGS.map(({ r, label }) => (
                    <button key={r} className={`answer-btn answer-${r}`} disabled={busy} onClick={() => void answer(r)}>
                      <span className="answer-ivl">{card.next[r] > 0 ? formatInterval(card.next[r] - Date.now()) : 'done'}</span>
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
                <button className="link-btn" onClick={() => showCardInfo(card.card.id)}>
                  Card info <Kbd>I</Kbd>
                </button>
                {card.card.occlusion ? (
                  <button
                    className="link-btn"
                    onClick={() => setState({ occlusion: { path: card.card.notePath, line: card.card.line, endLine: card.card.endLine, data: card.card.occlusion!.data } })}
                  >
                    Edit masks
                  </button>
                ) : null}
                <button className="link-btn" onClick={() => void mark()}>
                  {card.marked ? 'Unmark' : 'Mark'} <Kbd>*</Kbd>
                </button>
                <label className="link-select">
                  <span className="visually-hidden">Flag</span>
                  <select
                    value={String(card.flag)}
                    aria-label="Flag"
                    onChange={(e) => void flag(Number(e.target.value) as FlagNumber)}
                  >
                    {FLAGS.map((name, i) => (
                      <option key={i} value={i}>
                        {i ? `${name} flag (${formatHotkey(`Mod+${i}`)})` : 'No flag'}
                      </option>
                    ))}
                  </select>
                </label>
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
                  ? `You studied ${done} card${done === 1 ? '' : 's'}. ${'session' in source ? 'This session is done.' : 'Nothing else is due today.'}`
                  : 'session' in source
                    ? 'No cards in this session right now.'
                    : 'Nothing is due in this deck today.'}
            </EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}
