import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, EmptyState, Select } from '@basalt/ui';
import { formatInterval, type Bucket, type DeckNode, type ReviewStats, type StatsRange } from '@basalt/core/browser';
import { api, errorToast } from '../lib/actions';
import { toast } from '../lib/store';
import { LabeledToggle } from './LabeledToggle';

// Series colours are chart tokens (app.css), validated for colour-vision deficiency in both themes.
const SERIES = {
  mature: { name: 'Mature', color: 'var(--chart-mature)' },
  young: { name: 'Young', color: 'var(--chart-young)' },
  learn: { name: 'Learning', color: 'var(--chart-learn)' },
  relearn: { name: 'Relearning', color: 'var(--chart-relearn)' },
  new: { name: 'New', color: 'var(--chart-new)' },
  reviews: { name: 'Reviews', color: 'var(--chart-young)' },
  newCards: { name: 'New cards', color: 'var(--chart-new)' },
  memorized: { name: 'Memorized', color: 'var(--chart-mature)' },
  again: { name: 'Again', color: 'var(--chart-relearn)' },
  hard: { name: 'Hard', color: 'var(--chart-learn)' },
  good: { name: 'Good', color: 'var(--chart-mature)' },
  easy: { name: 'Easy', color: 'var(--chart-young)' },
} as const;
export type SeriesKey = keyof typeof SERIES;

const RANGES: { value: StatsRange; label: string }[] = [
  { value: 'month', label: 'Last month' },
  { value: 'quarter', label: 'Last 3 months' },
  { value: 'year', label: 'Last year' },
  { value: 'all', label: 'All time' },
];

const fmt = new Intl.NumberFormat();
const compact = (n: number) => (n >= 10000 ? new Intl.NumberFormat(undefined, { notation: 'compact' }).format(n) : fmt.format(n));
const minutes = (ms: number) => (ms < 60000 ? `${Math.round(ms / 1000)}s` : ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${(ms / 3600000).toFixed(1)} h`);
const dayLabel = (t: number, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) => new Date(t).toLocaleDateString(undefined, opts);

/** Rounds up to a clean axis maximum and its ticks. */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw;
  const top = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

interface Tip {
  x: number;
  y: number;
  title: string;
  rows: { name: string; value: string; color?: string }[];
}

function TipBox({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div className="chart-tip" role="status" style={{ left: tip.x, top: tip.y }}>
      <div className="chart-tip-title">{tip.title}</div>
      {tip.rows.map((r) => (
        <div key={r.name} className="chart-tip-row">
          {r.color ? <span className="swatch" style={{ background: r.color }} /> : null}
          <span>{r.name}</span>
          <b>{r.value}</b>
        </div>
      ))}
    </div>
  );
}

export function Legend({ keys }: { keys: SeriesKey[] }) {
  return (
    <div className="chart-legend">
      {keys.map((k) => (
        <span key={k}>
          <span className="swatch" style={{ background: SERIES[k].color }} />
          {SERIES[k].name}
        </span>
      ))}
    </div>
  );
}

export interface Column {
  label: string;
  /** Tooltip title. */
  title: string;
  values: number[];
}

/** Columns from one baseline; stacked when there is more than one series. */
export function ColumnChart({ columns, series, height = 180, unit = 'cards', label }: { columns: Column[]; series: SeriesKey[]; height?: number; unit?: string; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const [hover, setHover] = useState(-1);
  const left = 40;
  const bottom = 22;
  const top = 8;
  const plotW = width - left - 4;
  const plotH = height - bottom - top;
  const totals = columns.map((c) => c.values.reduce((a, b) => a + b, 0));
  const ticks = niceTicks(Math.max(...totals, 0));
  const max = ticks[ticks.length - 1] || 1;
  const band = plotW / Math.max(1, columns.length);
  const barW = Math.max(2, Math.min(24, band - (band > 6 ? 2 : 0)));
  const every = Math.max(1, Math.ceil(columns.length / Math.max(1, Math.floor(plotW / 56))));
  const y = (v: number) => top + plotH - (v / max) * plotH;
  const summary = `${label}: ${columns.length} columns, highest ${fmt.format(Math.max(...totals, 0))} ${unit}.`;
  return (
    <div className="chart" ref={ref} onMouseLeave={() => (setTip(null), setHover(-1))}>
      <svg width={width} height={height} role="img" aria-label={summary}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="chart-grid" x1={left} x2={width - 4} y1={y(t) + 0.5} y2={y(t) + 0.5} />
            <text className="chart-axis" x={left - 6} y={y(t)} dy="0.32em" textAnchor="end">
              {compact(t)}
            </text>
          </g>
        ))}
        {columns.map((c, i) => {
          const cx = left + band * i + band / 2;
          let acc = 0;
          const segs = c.values.map((v, si) => ({ v, si })).filter((s) => s.v > 0);
          return (
            <g key={i}>
              {hover === i ? <rect className="chart-hover-band" x={left + band * i} y={top} width={band} height={plotH} /> : null}
              {segs.map(({ v, si }, k) => {
                const y0 = y(acc);
                acc += v;
                const y1 = y(acc);
                const last = k === segs.length - 1;
                // 2px surface gap between stacked segments; 4px rounded data end on the top one.
                const h = Math.max(0, y0 - y1 - (k > 0 ? 2 : 0));
                const x = cx - barW / 2;
                const r = last ? Math.min(4, barW / 2, h) : 0;
                const yTop = y1;
                const d = `M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${yTop + h} Z`;
                return <path key={si} d={d} fill={SERIES[series[si]].color} />;
              })}
              {i % every === 0 ? (
                <text className="chart-axis" x={cx} y={height - 6} textAnchor="middle">
                  {c.label}
                </text>
              ) : null}
              <rect
                className="chart-hit"
                x={left + band * i}
                y={top}
                width={band}
                height={plotH}
                onMouseEnter={() => {
                  setHover(i);
                  setTip({
                    x: Math.min(cx + 12, width - 180),
                    y: 8,
                    title: c.title,
                    rows: series.length > 1 ? [...series.map((s, si) => ({ name: SERIES[s].name, value: fmt.format(c.values[si]), color: SERIES[s].color })), { name: 'Total', value: fmt.format(totals[i]) }] : [{ name: unit[0].toUpperCase() + unit.slice(1), value: fmt.format(totals[i]) }],
                  });
                }}
              />
            </g>
          );
        })}
        <line className="chart-baseline" x1={left} x2={width - 4} y1={top + plotH + 0.5} y2={top + plotH + 0.5} />
      </svg>
      <TipBox tip={tip} />
    </div>
  );
}

export function DataTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="chart-table-wrap">
      <table className="props-table chart-table">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} className={i ? 'num' : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j} className={j ? 'num' : undefined}>
                  {typeof v === 'number' ? fmt.format(v) : v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Panel({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="stats-panel" aria-label={title}>
      <h2>{title}</h2>
      {note ? <p className="muted stats-note">{note}</p> : null}
      {children}
    </section>
  );
}

/** Reviews per day as honey hex cells, a week per column. */
function Heatmap({ days }: { days: ReviewStats['days'] }) {
  const [tip, setTip] = useState<Tip | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const shown = days.slice(-371);
  const counts = shown.map((d) => d.learn + d.young + d.mature + d.relearn);
  const max = Math.max(1, ...counts);
  const level = (n: number) => (n === 0 ? 0 : Math.min(4, 1 + Math.floor((n / max) * 3.999)));
  const lead = shown.length ? (new Date(shown[0].day).getDay() + 6) % 7 : 0; // Monday first
  return (
    <div className="heatmap-wrap" ref={ref} onMouseLeave={() => setTip(null)}>
      <div className="heatmap" role="img" aria-label={`Reviews per day over ${shown.length} days, most ${max} in a day.`}>
        {Array.from({ length: lead }, (_, i) => (
          <span key={`pad${i}`} className="hm-cell hm-pad" />
        ))}
        {shown.map((d, i) => (
          <span
            key={d.day}
            className={`hm-cell hm-${level(counts[i])}`}
            onMouseEnter={(e) => {
              const r = (e.target as HTMLElement).getBoundingClientRect();
              const box = ref.current!.getBoundingClientRect();
              setTip({ x: Math.min(r.left - box.left + 14, box.width - 170), y: r.top - box.top - 52, title: dayLabel(d.day, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), rows: [{ name: 'Reviews', value: fmt.format(counts[i]) }] });
            }}
          />
        ))}
      </div>
      <div className="heatmap-key muted">
        Less
        {[0, 1, 2, 3, 4].map((l) => (
          <span key={l} className={`hm-cell hm-${l}`} />
        ))}
        More
      </div>
      <TipBox tip={tip} />
    </div>
  );
}

function bucketLabel(b: Bucket, unit: string): string {
  if (b.to === Infinity) return `${b.from}${unit}+`;
  if (b.to - b.from === 1) return `${b.from}${unit}`;
  return `${b.from}–${b.to - 1}${unit}`;
}

function flattenDecks(nodes: DeckNode[], out: { value: string; label: string }[] = [], depth = 0) {
  for (const n of nodes) {
    out.push({ value: n.path, label: `${'  '.repeat(depth)}${n.name}` });
    flattenDecks(n.children, out, depth + 1);
  }
  return out;
}

/** The scope option that switches to a card search. */
const SEARCH = '\u0001search';

export function StatsView() {
  const [deck, setDeck] = useState('');
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [range, setRange] = useState<StatsRange>('month');
  const [table, setTable] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const savePdf = async () => {
    // Print styles show only this view (and the elements around it) while these classes are on.
    const target = rootRef.current;
    const path: Element[] = [];
    for (let el = target?.parentElement; el && el !== document.body; el = el.parentElement) path.push(el);
    target?.classList.add('print-target');
    path.forEach((el) => el.classList.add('print-path'));
    document.documentElement.classList.add('print-stats');
    try {
      const path = await api().app.savePdf(`Statistics ${new Date().toISOString().slice(0, 10)}`);
      if (path) toast({ tone: 'success', title: 'Saved the statistics as a PDF', body: path }, 4000);
    } catch (e) {
      errorToast("Couldn't save the PDF", e);
    } finally {
      document.documentElement.classList.remove('print-stats');
      target?.classList.remove('print-target');
      path.forEach((el) => el.classList.remove('print-path'));
    }
  };
  const [stats, setStats] = useState<ReviewStats | null>(null);
  const [decks, setDecks] = useState<DeckNode[]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => api().review.onChange(() => setVersion((v) => v + 1)), []);
  useEffect(() => {
    let live = true;
    const scope = deck === SEARCH ? { search: search.trim() || undefined } : { deck: deck || undefined };
    Promise.all([api().review.stats({ ...scope, range }), api().review.decks()])
      .then(([s, d]) => {
        if (!live) return;
        setStats(s);
        setDecks(d);
      })
      .catch((e) => errorToast("Couldn't load statistics", e));
    return () => {
      live = false;
    };
  }, [deck, search, range, version]);

  const deckOptions = useMemo(() => [{ value: '', label: 'All decks' }, ...flattenDecks(decks), { value: SEARCH, label: 'Cards a search finds' }], [decks]);
  if (!stats) return <div className="review" />;
  const total = Object.values(stats.counts).reduce((a, b) => a + b, 0);
  const t = stats.today;
  const reviewedInRange = stats.days.reduce((a, d) => a + d.learn + d.young + d.mature + d.relearn, 0);
  const timeInRange = stats.days.reduce((a, d) => a + d.timeMs, 0);
  const pass = (x: { pass: number; total: number }) => (x.total ? `${Math.round((x.pass / x.total) * 100)}%` : '—');

  // Reviews per day: weekly columns when the range is long.
  const perDay = stats.days.length > 100;
  const reviewCols: Column[] = [];
  for (let i = 0; i < stats.days.length; i += perDay ? 7 : 1) {
    const chunk = stats.days.slice(i, i + (perDay ? 7 : 1));
    const sum = (k: 'mature' | 'young' | 'learn' | 'relearn') => chunk.reduce((a, d) => a + d[k], 0);
    reviewCols.push({
      label: dayLabel(chunk[0].day),
      title: perDay ? `Week of ${dayLabel(chunk[0].day, { month: 'short', day: 'numeric', year: 'numeric' })}` : dayLabel(chunk[0].day, { weekday: 'short', month: 'short', day: 'numeric' }),
      values: [sum('mature'), sum('young'), sum('learn'), sum('relearn')],
    });
  }
  const dueDays = stats.futureDue.slice(0, range === 'month' ? 31 : range === 'quarter' ? 92 : 365);
  const dueCols: Column[] = dueDays.map((n, i) => ({
    label: i === 0 ? 'Today' : `+${i}d`,
    title: i === 0 ? `Today (${fmt.format(stats.overdue)} overdue)` : i === 1 ? 'Tomorrow' : `In ${i} days`,
    values: [n],
  }));
  const hist = (b: Bucket[], unit: string): Column[] => b.map((x) => ({ label: bucketLabel(x, unit), title: bucketLabel(x, unit === '%' ? '%' : unit === 'd' ? ' days' : ''), values: [x.count] }));
  const diffCols: Column[] = stats.difficulty.map((x, i) => ({ label: `${(i + 1) * 10}%`, title: `Difficulty ${i * 10}–${(i + 1) * 10}%`, values: [x.count] }));

  const counts: { key: SeriesKey; n: number }[] = [
    { key: 'new', n: stats.counts.new },
    { key: 'learn', n: stats.counts.learning },
    { key: 'relearn', n: stats.counts.relearning },
    { key: 'young', n: stats.counts.young },
    { key: 'mature', n: stats.counts.mature },
  ];
  const active = counts.reduce((a, c) => a + c.n, 0);

  return (
    <div className="review stats" ref={rootRef}>
      <div className="review-inner stats-inner">
        <header className="review-head">
          <h1>Statistics</h1>
          <div className="stats-controls">
            <Select aria-label="Deck" value={deck} onChange={(e) => setDeck(e.target.value)} options={deckOptions} />
            {deck === SEARCH ? (
              <input
                className="stats-search"
                aria-label="Card search"
                placeholder="tag:verbs is:review"
                spellCheck={false}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => setSearch(draft)}
                onKeyDown={(e) => e.key === 'Enter' && setSearch(draft)}
              />
            ) : null}
            <Select aria-label="Period" value={range} onChange={(e) => setRange(e.target.value as StatsRange)} options={RANGES} />
            <LabeledToggle label="Show as tables" checked={table} onChange={setTable} />
            <Button size="sm" variant="quiet" onClick={() => void savePdf()}>
              Save PDF
            </Button>
          </div>
        </header>
        {!total && deck === SEARCH && search.trim() ? (
          <EmptyState icon="search" title="No cards match">
            Try a different search, like <code>deck:French</code>, <code>tag:verbs</code> or <code>edited:7</code>.
          </EmptyState>
        ) : !total ? (
          <EmptyState icon="task" title="No flashcards yet">
            Tag a note #cards and write a card like Question :: Answer, then study it.
          </EmptyState>
        ) : (
          <>
            <div className="stat-tiles">
              <div className="stat-tile">
                <span className="stat-label">Studied today</span>
                <span className="stat-value">{fmt.format(t.reviews)}</span>
                <span className="stat-sub">{t.reviews ? `cards in ${minutes(t.timeMs)}` : 'cards'}</span>
              </div>
              <div className="stat-tile">
                <span className="stat-label">Correct today</span>
                <span className="stat-value">{t.correct == null ? '—' : `${Math.round(t.correct * 100)}%`}</span>
                <span className="stat-sub">{fmt.format(t.again)} answered Again</span>
              </div>
              <div className="stat-tile">
                <span className="stat-label">Due tomorrow</span>
                <span className="stat-value">{fmt.format(stats.futureDue[1] ?? 0)}</span>
                <span className="stat-sub">{fmt.format(stats.futureDue.slice(0, 7).reduce((a, b) => a + b, 0))} this week</span>
              </div>
              <div className="stat-tile">
                <span className="stat-label">Streak</span>
                <span className="stat-value">{fmt.format(stats.streak)}</span>
                <span className="stat-sub">{stats.streak === 1 ? 'day' : 'days'} · studied {Math.round(stats.daysStudied * 100)}% of days</span>
              </div>
            </div>
            <p className="muted stats-today">
              Today: {fmt.format(t.new)} new, {fmt.format(t.learn)} learning, {fmt.format(t.review)} review, {fmt.format(t.relearn)} relearning. In this period: {fmt.format(reviewedInRange)} reviews in {minutes(timeInRange)}.
            </p>

            <Panel title="Future due" note={stats.overdue ? `${fmt.format(stats.overdue)} overdue, counted in today.` : 'Reviews that come due each day.'}>
              {table ? <DataTable head={['Day', 'Cards due']} rows={dueCols.map((c) => [c.title, c.values[0]])} /> : <ColumnChart label="Future due" columns={dueCols} series={['young']} />}
            </Panel>

            <Panel title="Calendar" note="Each hexagon is a day; the more reviews, the deeper the colour.">
              {table ? (
                <DataTable head={['Day', 'Reviews']} rows={stats.days.filter((d) => d.learn + d.young + d.mature + d.relearn).map((d) => [dayLabel(d.day, { year: 'numeric', month: 'short', day: 'numeric' }), d.learn + d.young + d.mature + d.relearn])} />
              ) : (
                <Heatmap days={stats.days} />
              )}
            </Panel>

            <Panel title="Reviews" note={perDay ? 'Per week, by the kind of card answered.' : 'Per day, by the kind of card answered.'}>
              {table ? (
                <DataTable head={['Day', 'Mature', 'Young', 'Learning', 'Relearning']} rows={reviewCols.map((c) => [c.title, ...c.values])} />
              ) : (
                <>
                  <Legend keys={['mature', 'young', 'learn', 'relearn']} />
                  <ColumnChart label="Reviews" unit="reviews" columns={reviewCols} series={['mature', 'young', 'learn', 'relearn']} />
                </>
              )}
            </Panel>

            <Panel title="Card counts" note={`${fmt.format(total)} cards${stats.counts.suspended ? `, ${fmt.format(stats.counts.suspended)} suspended` : ''}${stats.counts.buried ? `, ${fmt.format(stats.counts.buried)} buried` : ''}. Mature cards have an interval of 21 days or more.`}>
              {table ? (
                <DataTable head={['State', 'Cards']} rows={[...counts.map((c) => [SERIES[c.key].name, c.n]), ['Suspended', stats.counts.suspended], ['Buried', stats.counts.buried]]} />
              ) : (
                <>
                  <div className="share-bar" role="img" aria-label={counts.map((c) => `${SERIES[c.key].name} ${c.n}`).join(', ')}>
                    {counts
                      .filter((c) => c.n > 0)
                      .map((c) => {
                        const share = c.n / Math.max(1, active);
                        return (
                          <span key={c.key} className={`share-part share-${c.key}`} style={{ flexGrow: c.n, background: SERIES[c.key].color }} title={`${SERIES[c.key].name}: ${fmt.format(c.n)} (${Math.round(share * 100)}%)`}>
                            {share >= 0.08 ? `${Math.round(share * 100)}%` : ''}
                          </span>
                        );
                      })}
                  </div>
                  <Legend keys={counts.map((c) => c.key)} />
                </>
              )}
            </Panel>

            <div className="stats-grid">
              <Panel title="Intervals" note="Days until review cards come back.">
                {table ? <DataTable head={['Interval', 'Cards']} rows={stats.intervals.map((b) => [bucketLabel(b, ' days'), b.count])} /> : <ColumnChart label="Intervals" columns={hist(stats.intervals, 'd')} series={['young']} height={150} />}
              </Panel>
              <Panel title="Recall now" note="Chance of remembering each studied card today.">
                {table ? (
                  <DataTable head={['Recall', 'Cards']} rows={stats.retrievability.map((b) => [bucketLabel(b, '%'), b.count])} />
                ) : (
                  <ColumnChart label="Recall now" columns={hist(stats.retrievability, '%')} series={['young']} height={150} />
                )}
              </Panel>
              <Panel title="Difficulty" note="How hard each studied card is for you.">
                {table ? <DataTable head={['Difficulty', 'Cards']} rows={diffCols.map((c) => [c.title, c.values[0]])} /> : <ColumnChart label="Difficulty" columns={diffCols} series={['young']} height={150} />}
              </Panel>
              <Panel title="Stability" note="Days until recall drops to 90%.">
                {table ? <DataTable head={['Stability', 'Cards']} rows={stats.stability.map((b) => [bucketLabel(b, ' days'), b.count])} /> : <ColumnChart label="Stability" columns={hist(stats.stability, 'd')} series={['young']} height={150} />}
              </Panel>
            </div>

            <div className="stats-grid">
              <Panel title="Answer buttons" note="How often you pressed each button in this period.">
                {table ? (
                  <DataTable
                    head={['Cards', 'Again', 'Hard', 'Good', 'Easy']}
                    rows={[
                      ['Learning', ...stats.buttons.learn],
                      ['Young', ...stats.buttons.young],
                      ['Mature', ...stats.buttons.mature],
                    ]}
                  />
                ) : (
                  <>
                    <Legend keys={['again', 'hard', 'good', 'easy']} />
                    <ColumnChart
                      label="Answer buttons"
                      unit="answers"
                      height={150}
                      series={['again', 'hard', 'good', 'easy']}
                      columns={[
                        { label: 'Learning', title: 'Learning cards', values: stats.buttons.learn },
                        { label: 'Young', title: 'Young cards', values: stats.buttons.young },
                        { label: 'Mature', title: 'Mature cards', values: stats.buttons.mature },
                      ]}
                    />
                  </>
                )}
              </Panel>
              <Panel title="By hour" note="Answers in this period by the hour you gave them.">
                {table ? (
                  <DataTable head={['Hour', 'Answers', 'Passed']} rows={stats.hours.map((h, i) => [`${String(i).padStart(2, '0')}:00`, h.total, pass(h)])} />
                ) : (
                  <ColumnChart
                    label="Answers by hour"
                    unit="answers"
                    height={150}
                    series={['reviews']}
                    columns={stats.hours.map((h, i) => ({ label: String(i), title: `${String(i).padStart(2, '0')}:00–${String(i + 1).padStart(2, '0')}:00 · ${pass(h)} passed`, values: [h.total] }))}
                  />
                )}
              </Panel>
            </div>

            <Panel title="True retention" note="Review answers that weren't Again, over fixed periods.">
              <DataTable
                head={['Period', 'Young passed', 'Young reviews', 'Mature passed', 'Mature reviews']}
                rows={stats.trueRetention.map((p) => [p.label, pass(p.young), p.young.total, pass(p.mature), p.mature.total])}
              />
            </Panel>

            <Panel title="Retention" note="Review answers in this period that weren't Again.">
              <DataTable
                head={['Cards', 'Passed', 'Reviews', 'Again', 'Hard', 'Good', 'Easy']}
                rows={[
                  ['Young', pass(stats.retention.young), stats.retention.young.total, ...stats.buttons.young],
                  ['Mature', pass(stats.retention.mature), stats.retention.mature.total, ...stats.buttons.mature],
                  ['Learning', '—', stats.buttons.learn.reduce((a, b) => a + b, 0), ...stats.buttons.learn],
                ]}
              />
              <p className="muted stats-note">Average interval of review cards: {stats.intervals.some((b) => b.count) ? formatInterval(avgInterval(stats.intervals) * 86400000) : '—'}.</p>
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}

/** Rough mean from histogram buckets (bucket midpoints). */
function avgInterval(b: Bucket[]): number {
  let n = 0;
  let sum = 0;
  for (const x of b) {
    const mid = x.to === Infinity ? x.from * 1.5 : (x.from + x.to - 1) / 2;
    n += x.count;
    sum += mid * x.count;
  }
  return n ? sum / n : 0;
}
