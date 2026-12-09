import { useState } from 'react';
import { Button, SettingRow, SettingsGroup } from '@basalt/ui';
import type { FsrsMetrics, NamedPreset, ReviewPreset, SimResult } from '@basalt/core/browser';
import { api, errorToast } from '../lib/actions';
import { toast } from '../lib/store';
import { NumberSetting } from './PresetFields';
import { ColumnChart, DataTable, Legend, Panel, type Column } from './StatsView';
import { LabeledToggle } from './LabeledToggle';

const fmt = new Intl.NumberFormat();
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const metrics = (m: FsrsMetrics) => `log loss ${m.logLoss.toFixed(4)}, RMSE ${pct(m.rmse)} over ${fmt.format(m.reviews)} reviews`;
const dateInput = (t: number) => (t ? new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 10) : '');

/** FSRS parameters, the optimizer and the simulator for the deck's preset. */
export function FsrsPanel({ deck, preset, set }: { deck: string; preset: NamedPreset; set: (patch: Partial<ReviewPreset>) => void }) {
  const [busy, setBusy] = useState<null | 'one' | 'all' | 'eval'>(null);
  const [report, setReport] = useState<string | null>(null);
  const [text, setText] = useState(preset.weights?.join(', ') ?? '');

  const optimize = async (which: 'one' | 'all') => {
    setBusy(which);
    setReport(null);
    try {
      const out = await api().review.optimize(which === 'all' ? 'all' : preset.id);
      const lines = out.map((o) =>
        o.error
          ? `${o.name}: ${o.error}`
          : o.result!.changed
            ? `${o.name}: new parameters saved. Before: ${metrics(o.result!.before)}. After: ${metrics(o.result!.after)}.`
            : `${o.name}: the current parameters already fit best (${metrics(o.result!.before)}).`,
      );
      setReport(lines.join('\n'));
      const mine = out.find((o) => o.preset === preset.id);
      if (mine?.result?.changed) setText(mine.result.weights.join(', '));
      const failed = out.every((o) => o.error);
      toast(
        {
          tone: failed ? 'danger' : 'neutral',
          title: failed ? "Couldn't optimize" : out.some((o) => o.result?.changed) ? 'Parameters optimized' : 'Nothing to change',
          body: 'Details are in the deck options.',
        },
        3000,
      );
    } catch (e) {
      errorToast("Couldn't optimize", e);
    } finally {
      setBusy(null);
    }
  };

  const evaluate = async () => {
    setBusy('eval');
    try {
      const m = await api().review.evaluate(preset.id);
      setReport(m.reviews ? `${preset.name}: ${metrics(m)}.` : `${preset.name}: no reviews a day or more apart to evaluate yet.`);
    } catch (e) {
      errorToast("Couldn't evaluate", e);
    } finally {
      setBusy(null);
    }
  };

  const saveWeights = () => {
    const t = text.trim();
    if (!t) return set({ weights: [] });
    const w = t.split(/[\s,]+/).filter(Boolean).map(Number);
    if (w.length !== 21 || w.some((n) => !Number.isFinite(n))) {
      setText(preset.weights?.join(', ') ?? '');
      return toast({ tone: 'danger', title: 'Parameters not saved', body: 'FSRS needs 21 numbers, separated by commas. Leave it empty for the defaults.' }, 4000);
    }
    set({ weights: w });
  };

  return (
    <>
      <SettingsGroup title="FSRS">
        <SettingRow label="Parameters" description="Fitted to your reviews by Optimize. Leave empty for the defaults. Changing them reschedules the cards.">
          <input
            className="setting-input fsrs-weights"
            aria-label="FSRS parameters"
            placeholder="Defaults"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={saveWeights}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </SettingRow>
        <SettingRow label="Ignore reviews before" description="Leave out cards first studied before this day when optimizing.">
          <input
            type="date"
            className="setting-input"
            aria-label="Ignore reviews before"
            value={dateInput(preset.optimizeFrom)}
            onChange={(e) => set({ optimizeFrom: e.target.value ? new Date(`${e.target.value}T00:00`).getTime() : 0 })}
          />
        </SettingRow>
        <div className="fsrs-actions">
          <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void optimize('one')}>
            {busy === 'one' ? 'Optimizing…' : 'Optimize'}
          </Button>
          <Button size="sm" variant="quiet" disabled={!!busy} onClick={() => void optimize('all')}>
            {busy === 'all' ? 'Optimizing all…' : 'Optimize all presets'}
          </Button>
          <Button size="sm" variant="quiet" disabled={!!busy} onClick={() => void evaluate()}>
            Evaluate
          </Button>
        </div>
        {report ? (
          <p className="fsrs-report" role="status">
            {report}
          </p>
        ) : null}
      </SettingsGroup>
      <Simulator deck={deck} preset={preset} />
    </>
  );
}

/** Groups days into weeks once the range is long, so columns stay readable. */
function columnsOf(r: SimResult, pick: (d: SimResult['days'][number]) => number[], sum: boolean): Column[] {
  const per = r.days.length > 90 ? 7 : 1;
  const out: Column[] = [];
  for (let i = 0; i < r.days.length; i += per) {
    const chunk = r.days.slice(i, i + per);
    const values = sum ? chunk.map(pick).reduce((a, b) => a.map((v, k) => v + b[k])) : pick(chunk.at(-1)!);
    const from = chunk[0].day + 1;
    out.push({ label: per > 1 ? `w${i / per + 1}` : String(from), title: per > 1 ? `Days ${from}–${chunk.at(-1)!.day + 1}` : `Day ${from}`, values });
  }
  return out;
}

function Simulator({ deck, preset }: { deck: string; preset: ReviewPreset }) {
  const [days, setDays] = useState(365);
  const [newPerDay, setNew] = useState(preset.newPerDay);
  const [reviews, setReviews] = useState(preset.reviewsPerDay);
  const [retention, setRetention] = useState(Math.round(preset.retention * 100));
  const [result, setResult] = useState<SimResult | null>(null);
  const [table, setTable] = useState(false);
  const run = async () => {
    try {
      setResult(await api().review.simulate(deck, { days, newPerDay, reviewsPerDay: reviews, retention: retention / 100 }));
    } catch (e) {
      errorToast("Couldn't simulate", e);
    }
  };
  const load = result ? columnsOf(result, (d) => [d.reviews, d.news], true) : [];
  const memo = result ? columnsOf(result, (d) => [d.memorized], false) : [];
  return (
    <SettingsGroup title="Simulator">
      <p className="muted small">See the workload and how much you would remember with these settings, from the cards in this deck.</p>
      <div className="sim-inputs">
        <label className="dialog-field">
          Days
          <NumberSetting label="Days to simulate" value={days} min={7} max={3650} onSave={setDays} />
        </label>
        <label className="dialog-field">
          New cards a day
          <NumberSetting label="Simulated new cards a day" value={newPerDay} min={0} max={9999} onSave={setNew} />
        </label>
        <label className="dialog-field">
          Reviews a day
          <NumberSetting label="Simulated reviews a day" value={reviews} min={0} max={99999} onSave={setReviews} />
        </label>
        <label className="dialog-field">
          Desired retention
          <NumberSetting label="Simulated desired retention" value={retention} min={70} max={99} onSave={setRetention} suffix="%" />
        </label>
        <Button size="sm" variant="secondary" onClick={() => void run()}>
          Simulate
        </Button>
      </div>
      {result ? (
        <div className="sim-result" aria-label="Simulation">
          <div className="stat-tiles">
            <div className="stat-tile">
              <span className="stat-label">Cards studied</span>
              <span className="stat-value">{fmt.format(result.totalReviews)}</span>
              <span className="stat-sub">in {fmt.format(result.days.length)} days</span>
            </div>
            <div className="stat-tile">
              <span className="stat-label">Time a day</span>
              <span className="stat-value">{fmt.format(Math.round(result.totalMinutes / Math.max(1, result.days.length)))} min</span>
              <span className="stat-sub">on average</span>
            </div>
            <div className="stat-tile">
              <span className="stat-label">Remembered</span>
              <span className="stat-value">{fmt.format(result.memorized)}</span>
              <span className="stat-sub">cards at the end</span>
            </div>
          </div>
          <LabeledToggle label="Show as tables" checked={table} onChange={setTable} />
          <Panel title="Cards a day">
            {table ? (
              <DataTable head={['Period', 'Reviews', 'New cards']} rows={load.map((c) => [c.title, ...c.values])} />
            ) : (
              <>
                <Legend keys={['reviews', 'newCards']} />
                <ColumnChart columns={load} series={['reviews', 'newCards']} label="Simulated cards a day" height={160} />
              </>
            )}
          </Panel>
          <Panel title="Remembered">
            {table ? (
              <DataTable head={['Period', 'Remembered']} rows={memo.map((c) => [c.title, ...c.values])} />
            ) : (
              <ColumnChart columns={memo} series={['memorized']} label="Simulated cards remembered" height={140} />
            )}
          </Panel>
        </div>
      ) : null}
    </SettingsGroup>
  );
}
