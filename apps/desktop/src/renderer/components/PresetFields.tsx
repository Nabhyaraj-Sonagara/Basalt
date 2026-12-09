import { Select, SettingRow, SettingsGroup, Toggle } from '@basalt/ui';
import type { Mix, NewGather, NewSort, ReviewPreset, ReviewSort } from '@basalt/core/browser';
import { TextSetting } from './SettingControls';

export function NumberSetting({ value, min, max, step = 1, label, onSave, suffix }: { value: number; min: number; max: number; step?: number; label: string; onSave: (v: number) => void; suffix?: string }) {
  return (
    <span className="number-setting">
      <input
        type="number"
        className="setting-input setting-number"
        aria-label={label}
        defaultValue={value}
        key={value}
        min={min}
        max={max}
        step={step}
        onBlur={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v) && v !== value) onSave(Math.min(max, Math.max(min, v)));
          else e.target.value = String(value);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      {suffix ? <span className="muted">{suffix}</span> : null}
    </span>
  );
}

const MIX: { value: Mix; label: string }[] = [
  { value: 'mix', label: 'Mix with reviews' },
  { value: 'before', label: 'Show before reviews' },
  { value: 'after', label: 'Show after reviews' },
];

/** Every option a deck preset has, as setting rows. */
export function PresetFields({ p, set }: { p: ReviewPreset; set: (patch: Partial<ReviewPreset>) => void }) {
  return (
    <>
      <SettingsGroup title="Daily limits">
        <SettingRow label="New cards a day" description="The most new cards shown in a day, per deck.">
          <NumberSetting label="New cards a day" value={p.newPerDay} min={0} max={9999} onSave={(v) => set({ newPerDay: v })} />
        </SettingRow>
        <SettingRow label="Reviews a day" description="The most review cards shown in a day, per deck.">
          <NumberSetting label="Reviews a day" value={p.reviewsPerDay} min={0} max={99999} onSave={(v) => set({ reviewsPerDay: v })} />
        </SettingRow>
        <SettingRow label="New cards ignore the review limit" description="Show new cards even after the day's reviews have run out.">
          <Toggle checked={p.newIgnoreReviewLimit} label="New cards ignore the review limit" onChange={(v) => set({ newIgnoreReviewLimit: v })} />
        </SettingRow>
        <SettingRow label="Limits start from the top" description="When you study a subdeck, the limits of the decks above it apply too.">
          <Toggle checked={p.limitsStartFromTop} label="Limits start from the top" onChange={(v) => set({ limitsStartFromTop: v })} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Scheduling">
        <SettingRow label="Desired retention" description="How likely you want to be to remember a card when it comes back. Higher means more reviews. Changing it reschedules the cards.">
          <NumberSetting label="Desired retention" value={Math.round(p.retention * 100)} min={70} max={99} onSave={(v) => set({ retention: v / 100 })} suffix="%" />
        </SettingRow>
        <SettingRow label="Learning steps" description="Delays for new cards before they graduate, like “1m 10m”. Use m, h or d.">
          <TextSetting label="Learning steps" value={p.learningSteps} onSave={(v) => set({ learningSteps: v })} />
        </SettingRow>
        <SettingRow label="Relearning steps" description="Delays for cards you forgot, like “10m”.">
          <TextSetting label="Relearning steps" value={p.relearningSteps} onSave={(v) => set({ relearningSteps: v })} />
        </SettingRow>
        <SettingRow label="Maximum interval" description="The longest a card can wait between reviews.">
          <NumberSetting label="Maximum interval" value={p.maxInterval} min={1} max={36500} onSave={(v) => set({ maxInterval: v })} suffix="days" />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Order">
        <SettingRow label="Gather new cards" description="Which new cards are picked first.">
          <Select
            value={p.newGather}
            aria-label="Gather new cards"
            options={[
              { value: 'deck', label: 'By deck, then position' },
              { value: 'added', label: 'Oldest added first' },
              { value: 'random-notes', label: 'Random notes' },
              { value: 'random-cards', label: 'Random cards' },
            ]}
            onChange={(e) => set({ newGather: e.target.value as NewGather })}
          />
        </SettingRow>
        <SettingRow label="Sort new cards" description="The order the gathered new cards are shown in.">
          <Select
            value={p.newSort}
            aria-label="Sort new cards"
            options={[
              { value: 'gathered', label: 'As gathered' },
              { value: 'card-type', label: 'By card type' },
              { value: 'random', label: 'Random' },
            ]}
            onChange={(e) => set({ newSort: e.target.value as NewSort })}
          />
        </SettingRow>
        <SettingRow label="New cards" description="When new cards appear among reviews.">
          <Select value={p.newMix} aria-label="New card order" options={MIX} onChange={(e) => set({ newMix: e.target.value as Mix })} />
        </SettingRow>
        <SettingRow label="Day-long learning steps" description="When learning cards with steps of a day or more appear among reviews.">
          <Select value={p.interdayMix} aria-label="Day-long learning order" options={MIX} onChange={(e) => set({ interdayMix: e.target.value as Mix })} />
        </SettingRow>
        <SettingRow label="Sort reviews" description="The order review cards are shown in.">
          <Select
            value={p.reviewSort}
            aria-label="Sort reviews"
            options={[
              { value: 'due', label: 'Due date' },
              { value: 'deck', label: 'Deck, then due date' },
              { value: 'retrievability', label: 'Most likely forgotten first' },
              { value: 'interval-asc', label: 'Shortest interval first' },
              { value: 'interval-desc', label: 'Longest interval first' },
              { value: 'random', label: 'Random' },
            ]}
            onChange={(e) => set({ reviewSort: e.target.value as ReviewSort })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Siblings">
        <SettingRow label="Hide new siblings" description="After you answer a card, other new cards from the same line wait until tomorrow.">
          <Toggle checked={p.buryNew} label="Hide new siblings" onChange={(v) => set({ buryNew: v })} />
        </SettingRow>
        <SettingRow label="Hide review siblings" description="The same for review cards.">
          <Toggle checked={p.buryReview} label="Hide review siblings" onChange={(v) => set({ buryReview: v })} />
        </SettingRow>
        <SettingRow label="Hide learning siblings" description="The same for learning cards with day-long steps.">
          <Toggle checked={p.buryInterday} label="Hide learning siblings" onChange={(v) => set({ buryInterday: v })} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Leeches and timer">
        <SettingRow label="Leech after" description="Cards you keep forgetting are tagged #leech after this many lapses, then again every half as many. 0 turns it off.">
          <NumberSetting label="Leech after" value={p.leechThreshold} min={0} max={99} onSave={(v) => set({ leechThreshold: v })} suffix="lapses" />
        </SettingRow>
        <SettingRow label="When a card becomes a leech" description="Tagging only marks it; suspending also stops showing it.">
          <Select
            value={p.leechAction}
            aria-label="Leech action"
            options={[
              { value: 'tag', label: 'Tag it' },
              { value: 'suspend', label: 'Tag and suspend it' },
            ]}
            onChange={(e) => set({ leechAction: e.target.value as 'tag' | 'suspend' })}
          />
        </SettingRow>
        <SettingRow label="Longest answer time" description="Answers that take longer count as this long in statistics.">
          <NumberSetting label="Longest answer time" value={p.maxAnswerSecs} min={5} max={3600} onSave={(v) => set({ maxAnswerSecs: v })} suffix="seconds" />
        </SettingRow>
        <SettingRow label="Show a timer" description="Show how long you've been on the card.">
          <Toggle checked={p.showTimer} label="Show a timer" onChange={(v) => set({ showTimer: v })} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Audio">
        <SettingRow label="Play sounds automatically" description="Play a card's sounds and read marked text aloud when each side appears. Press R to play them again.">
          <Toggle checked={p.autoplay} label="Play sounds automatically" onChange={(v) => set({ autoplay: v })} />
        </SettingRow>
        <SettingRow label="Replay the question with the answer" description="When you press R on the answer, play the question's sounds first.">
          <Toggle checked={p.replayQuestion} label="Replay the question with the answer" onChange={(v) => set({ replayQuestion: v })} />
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
