import { useEffect, useState } from 'react';
import { Button, Kbd, Select, SettingRow, SettingsGroup, Toggle, Icon } from '@basalt/ui';
import type { HiveSettings } from '@basalt/core/browser';
import type { UpdateStatus } from '../../shared/api';
import { SyncSection } from './SyncSettings';
import { PluginSettings } from './PluginSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { AgentSection, DOCS_URL, McpSection } from './AgentSettings';
import { TextSetting } from './SettingControls';
import { COMMANDS, eventToHotkey, formatHotkey, hotkeyFor } from '../lib/commands';
import { api, errorToast, saveHiveAppearance } from '../lib/actions';
import { getState, setState, setTheme, toast, updateToast, dismissToast, useStore } from '../lib/store';

const SECTIONS = [
  { id: 'editor', label: 'Editor' },
  { id: 'files', label: 'Files and links' },
  { id: 'daily', label: 'Daily notes and templates' },
  { id: 'flashcards', label: 'Flashcards' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'hotkeys', label: 'Hotkeys' },
  { id: 'agent', label: 'AI agent' },
  { id: 'mcp', label: 'Connect with MCP' },
  { id: 'plugins', label: 'Plugins' },
  { id: 'sync', label: 'Sync' },
  { id: 'about', label: 'About and updates' },
];

function useHiveSettings(): [HiveSettings, (patch: Partial<HiveSettings>) => void] {
  const settings = useStore((s) => s.hive!.info.settings);
  const save = (patch: Partial<HiveSettings>) => {
    void api()
      .hive.saveSettings(patch)
      .then((next) => setState((s) => ({ hive: s.hive && { ...s.hive, info: { ...s.hive.info, settings: next } } })))
      .catch((e) => errorToast("Couldn't save settings", e));
  };
  return [settings, save];
}

function NumberSetting({ value, min, max, step = 1, label, onSave, suffix }: { value: number; min: number; max: number; step?: number; label: string; onSave: (v: number) => void; suffix?: string }) {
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

function FlashcardsSection() {
  const [s, save] = useHiveSettings();
  const r = s.review;
  const set = (patch: Partial<HiveSettings['review']>) => save({ review: { ...r, ...patch } });
  return (
    <>
      <SettingsGroup title="Flashcards">
        <SettingRow label="Notes with cards" description="Lines like “Question :: Answer” and clozes like {{c1::word}} become cards. Choose which notes are read.">
          <Select
            value={r.scope}
            options={[
              { value: 'tagged', label: 'Notes tagged #cards' },
              { value: 'all', label: 'Every note' },
            ]}
            onChange={(e) => set({ scope: e.target.value as 'tagged' | 'all' })}
          />
        </SettingRow>
        <SettingRow label="New cards a day" description="The most new cards shown in a day, per deck.">
          <NumberSetting label="New cards a day" value={r.newPerDay} min={0} max={9999} onSave={(v) => set({ newPerDay: v })} />
        </SettingRow>
        <SettingRow label="Reviews a day" description="The most review cards shown in a day, per deck.">
          <NumberSetting label="Reviews a day" value={r.reviewsPerDay} min={0} max={99999} onSave={(v) => set({ reviewsPerDay: v })} />
        </SettingRow>
        <SettingRow label="Next day starts at" description="Hour when a new study day begins, so late-night study counts for the day before.">
          <NumberSetting label="Next day starts at" value={r.dayStartHour} min={0} max={23} onSave={(v) => set({ dayStartHour: v })} suffix=":00" />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Scheduling">
        <SettingRow label="Desired retention" description="How likely you want to be to remember a card when it comes back. Higher means more reviews. Changing it reschedules every card.">
          <NumberSetting label="Desired retention" value={Math.round(r.retention * 100)} min={70} max={99} onSave={(v) => set({ retention: v / 100 })} suffix="%" />
        </SettingRow>
        <SettingRow label="Learning steps" description="Delays for new cards before they graduate, like “1m 10m”. Use m, h or d.">
          <TextSetting label="Learning steps" value={r.learningSteps} onSave={(v) => set({ learningSteps: v })} />
        </SettingRow>
        <SettingRow label="Relearning steps" description="Delays for cards you forgot, like “10m”.">
          <TextSetting label="Relearning steps" value={r.relearningSteps} onSave={(v) => set({ relearningSteps: v })} />
        </SettingRow>
        <SettingRow label="Maximum interval" description="The longest a card can wait between reviews.">
          <NumberSetting label="Maximum interval" value={r.maxInterval} min={1} max={36500} onSave={(v) => set({ maxInterval: v })} suffix="days" />
        </SettingRow>
      </SettingsGroup>
    </>
  );
}

function EditorSection() {
  const [s, save] = useHiveSettings();
  return (
    <SettingsGroup title="Editor">
      <SettingRow label="Default view for new tabs" description="Live preview hides Markdown syntax until your cursor reaches it.">
        <Select value={s.editor.defaultMode} options={[{ value: 'live', label: 'Live preview' }, { value: 'source', label: 'Source' }, { value: 'reading', label: 'Reading' }]} onChange={(e) => save({ editor: { ...s.editor, defaultMode: e.target.value as 'live' } })} />
      </SettingRow>
      <SettingRow label="Readable line length" description="Keep lines to about 68 characters.">
        <Toggle checked={s.editor.readableLineLength} onChange={(v) => save({ editor: { ...s.editor, readableLineLength: v } })} />
      </SettingRow>
      <SettingRow label="Spellcheck" description="Right-click a misspelled word for suggestions.">
        <Toggle checked={s.editor.spellcheck} onChange={(v) => save({ editor: { ...s.editor, spellcheck: v } })} />
      </SettingRow>
      <SettingRow label="Slash commands" description="Type / to insert headings, tasks, callouts, tables, links and templates.">
        <Toggle checked={s.editor.slashCommands !== false} onChange={(v) => save({ editor: { ...s.editor, slashCommands: v } })} />
      </SettingRow>
      <SettingRow label="Vim key bindings" description="Applies to notes opened after the change.">
        <Toggle checked={s.editor.vimMode} onChange={(v) => save({ editor: { ...s.editor, vimMode: v } })} />
      </SettingRow>
    </SettingsGroup>
  );
}

function FilesSection() {
  const [s, save] = useHiveSettings();
  return (
    <SettingsGroup title="Files and links">
      <SettingRow label="Folder for new notes" description="Leave empty for the hive root.">
        <TextSetting label="Folder for new notes" value={s.newNotes.folder} onSave={(v) => save({ newNotes: { folder: v } })} />
      </SettingRow>
      <SettingRow label="Folder for attachments" description="Pasted and dropped files go here.">
        <TextSetting label="Folder for attachments" value={s.attachments.folder} onSave={(v) => save({ attachments: { folder: v } })} />
      </SettingRow>
      <SettingRow label="Update links when renaming" description="Rewrites every link to a note you rename or move.">
        <Toggle checked={s.links.updateOnRename} onChange={(v) => save({ links: { ...s.links, updateOnRename: v } })} />
      </SettingRow>
      <SettingRow label="File recovery snapshots" description="How often to keep a copy of a note while you edit it, in minutes.">
        <TextSetting label="Snapshot interval" value={String(s.snapshots.intervalMinutes)} onSave={(v) => save({ snapshots: { ...s.snapshots, intervalMinutes: Math.max(1, Number(v) || 5) } })} />
      </SettingRow>
    </SettingsGroup>
  );
}

function DailySection() {
  const [s, save] = useHiveSettings();
  return (
    <>
      <SettingsGroup title="Daily notes">
        <SettingRow label="Date format" description="YYYY-MM-DD gives 2026-11-16. Use / for subfolders, like YYYY/MM/YYYY-MM-DD.">
          <TextSetting label="Daily note format" value={s.dailyNotes.format} onSave={(v) => save({ dailyNotes: { ...s.dailyNotes, format: v || 'YYYY-MM-DD' } })} />
        </SettingRow>
        <SettingRow label="Folder">
          <TextSetting label="Daily notes folder" value={s.dailyNotes.folder} onSave={(v) => save({ dailyNotes: { ...s.dailyNotes, folder: v } })} />
        </SettingRow>
        <SettingRow label="Template" description="A note to copy into each new daily note.">
          <TextSetting label="Daily note template" value={s.dailyNotes.template} placeholder="Templates/Daily" onSave={(v) => save({ dailyNotes: { ...s.dailyNotes, template: v } })} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Templates" description="Templates can use {{title}}, {{date}}, {{time}} and {{date:YYYY-MM-DD}}.">
        <SettingRow label="Templates folder">
          <TextSetting label="Templates folder" value={s.templates.folder} onSave={(v) => save({ templates: { ...s.templates, folder: v } })} />
        </SettingRow>
        <SettingRow label="Unique note name format">
          <TextSetting label="Unique note format" value={s.uniqueNote.format} onSave={(v) => save({ uniqueNote: { ...s.uniqueNote, format: v || 'YYYYMMDDHHmm' } })} />
        </SettingRow>
      </SettingsGroup>
    </>
  );
}

function AppearanceSection() {
  const snippets = useStore((s) => s.snippets);
  const enabled = useStore((s) => s.enabledSnippets);
  const setEnabled = (next: string[]) => {
    void saveHiveAppearance({ enabledSnippets: next });
  };
  return (
    <AppearanceSettings
      snippetsSection={
        <>
      <SettingsGroup title="CSS snippets" description="CSS files in .basalt/snippets/ in this hive.">
        {snippets.length ? (
          snippets.map((sn) => (
            <SettingRow key={sn.name} label={sn.name}>
              <Toggle checked={enabled.includes(sn.name)} onChange={(v) => setEnabled(v ? [...enabled, sn.name] : enabled.filter((x) => x !== sn.name))} />
            </SettingRow>
          ))
        ) : (
          <SettingRow label="No snippets yet" description="Add a .css file to .basalt/snippets/, then reload snippets.">
            <span />
          </SettingRow>
        )}
        <SettingRow label="Reload snippets">
          <Button size="sm" variant="secondary" onClick={() => void api().hive.snippets().then((sn) => setState({ snippets: sn }))}>
            Reload
          </Button>
        </SettingRow>
      </SettingsGroup>
        </>
      }
    />
  );
}

function HotkeysSection() {
  const hotkeys = useStore((s) => s.hotkeys);
  const [capturing, setCapturing] = useState<string | null>(null);
  const save = (next: Record<string, string>) => {
    setState({ hotkeys: next });
    void api().hive.writeConfig('hotkeys.json', next);
  };
  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return setCapturing(null);
      const hk = eventToHotkey(e);
      if (!hk) return;
      save({ ...getState().hotkeys, [capturing]: hk });
      setCapturing(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing]);
  return (
    <SettingsGroup title="Hotkeys" description="Click Change, then press the new keys. Esc cancels.">
      {COMMANDS.map((c) => {
        const hk = hotkeyFor(c);
        const clash = hk ? COMMANDS.find((o) => o.id !== c.id && hotkeyFor(o) === hk) : undefined;
        return (
          <SettingRow key={c.id} label={c.name} description={clash ? `Also used by “${clash.name}”` : undefined} tone={clash ? 'danger' : 'default'}>
            <span className="hotkey-cell">
              {capturing === c.id ? <span className="muted">Press keys…</span> : hk ? <Kbd>{formatHotkey(hk)}</Kbd> : <span className="muted">None</span>}
              <Button size="sm" variant="quiet" onClick={() => setCapturing(c.id)}>
                Change
              </Button>
              {c.id in hotkeys ? (
                <Button size="sm" variant="quiet" onClick={() => save(Object.fromEntries(Object.entries(hotkeys).filter(([k]) => k !== c.id)))}>
                  Reset
                </Button>
              ) : hk ? (
                <Button size="sm" variant="quiet" onClick={() => save({ ...hotkeys, [c.id]: '' })}>
                  Clear
                </Button>
              ) : null}
            </span>
          </SettingRow>
        );
      })}
    </SettingsGroup>
  );
}

const UPDATE_TEXT: Record<UpdateStatus['state'], string> = {
  idle: '',
  checking: 'Checking for updates…',
  current: 'You have the latest version.',
  available: 'A new version is available.',
  downloading: 'Downloading the update…',
  ready: 'The update is ready. It installs when you quit Basalt.',
  error: "Couldn't check for updates.",
  unsupported: 'Updates are checked only in installed builds, not in development.',
};

function AboutSection() {
  const [s, setS] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    void api().app.updateStatus().then(setS);
    return api().app.onUpdate(setS);
  }, []);
  if (!s) return null;
  const text = [UPDATE_TEXT[s.state], s.latest && s.latest !== s.version ? `Latest: ${s.latest}.` : '', s.state === 'downloading' && s.percent != null ? `${s.percent}%` : '', s.error ?? ''].filter(Boolean).join(' ');
  return (
    <SettingsGroup title="About Basalt" description="A local-first Markdown notes app. Your notes stay plain files in your hive.">
      <SettingRow label={`Version ${s.version}`} description={text || 'Basalt checks for updates when it starts and every few hours.'}>
        {s.state === 'ready' ? (
          <Button size="sm" variant="primary" onClick={() => void api().app.installUpdate()}>
            Restart and update
          </Button>
        ) : s.state === 'available' && s.downloadUrl ? (
          <Button size="sm" variant="primary" onClick={() => void api().app.installUpdate()}>
            Download {s.latest}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" disabled={s.state === 'checking' || s.state === 'downloading'} onClick={() => void api().app.checkForUpdates().then(setS)}>
            Check for updates
          </Button>
        )}
      </SettingRow>
      <SettingRow label="Documentation" description="Every feature and setting, explained.">
        <Button size="sm" variant="quiet" onClick={() => void api().app.openExternal(DOCS_URL)}>
          Open
        </Button>
      </SettingRow>
      <SettingRow label="Website" description="Downloads and release notes.">
        <Button size="sm" variant="quiet" onClick={() => void api().app.openExternal('https://nabhyaraj-sonagara.github.io/Basalt/')}>
          Open
        </Button>
      </SettingRow>
    </SettingsGroup>
  );
}

export function Settings() {
  const open = useStore((s) => s.settingsOpen);
  const hasHive = useStore((s) => !!s.hive);
  // Escape closes Settings even when focus has left it (e.g. after a confirmation dialog closed).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !getState().prompt) setState({ settingsOpen: null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open || !hasHive) return null;
  const close = () => setState({ settingsOpen: null });
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div className="settings" role="dialog" aria-label="Settings">
        <nav className="settings-nav">
          <div className="panel-label">Settings</div>
          {SECTIONS.map((s) => (
            <button key={s.id} className={open === s.id ? 'on' : ''} onClick={() => setState({ settingsOpen: s.id })}>
              {s.label}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <Button size="sm" variant="quiet" icon="close" aria-label="Close settings" className="settings-close" onClick={close} />
          {open === 'editor' ? <EditorSection /> : null}
          {open === 'files' ? <FilesSection /> : null}
          {open === 'daily' ? <DailySection /> : null}
          {open === 'flashcards' ? <FlashcardsSection /> : null}
          {open === 'appearance' ? <AppearanceSection /> : null}
          {open === 'hotkeys' ? <HotkeysSection /> : null}
          {open === 'agent' ? <AgentSection /> : null}
          {open === 'mcp' ? <McpSection /> : null}
          {open === 'plugins' ? <PluginSettings /> : null}
          {open === 'sync' ? <SyncSection /> : null}
          {open === 'about' ? <AboutSection /> : null}
        </div>
      </div>
    </div>
  );
}
