import { Button, SearchField, SettingRow, SettingsGroup, Toggle } from '@basalt/ui';
import { useEffect, useState } from 'react';
import type { CatalogEntry, PluginInfo } from '../../shared/api';
import { api, errorToast } from '../lib/actions';
import { FEATURES, setFeatureOn, useFeatures } from '../lib/features';
import { PERMISSION_TEXT, loadPlugins, missingPermissions, removePlugin, setPluginEnabled } from '../lib/plugins';
import { getState, setState, toast, useStore } from '../lib/store';

function describe(p: PluginInfo): string {
  const m = p.manifest!;
  const can = m.permissions.length ? `Can ${m.permissions.map((x) => PERMISSION_TEXT[x].toLowerCase()).join(' and ')}.` : 'Needs no access to your notes.';
  return [m.description, `v${m.version}${m.author ? ` by ${m.author}` : ''}. ${can}`].filter(Boolean).join(' ');
}

/** Asks before turning a plugin on, listing what it may do. */
function confirmEnable(p: PluginInfo): void {
  const m = p.manifest!;
  const asks = m.permissions.length ? m.permissions.map((x) => `• ${PERMISSION_TEXT[x]}`).join('\n') : '• Nothing beyond adding commands and status text';
  setState({
    prompt: {
      title: `Turn on ${m.name}?`,
      message: `${m.name} will run in a sandbox with no internet access. It asks to:\n${asks}\n\nOnly turn on plugins you trust.`,
      label: '',
      value: '',
      confirm: 'Turn on',
      onSubmit: async () => {
        try {
          await setPluginEnabled(p, true);
          toast({ tone: 'success', title: `${m.name} is on` });
        } catch (err) {
          errorToast("Couldn't turn it on", err);
        }
      },
    },
  });
}

type Tab = 'installed' | 'browse' | 'built-in';
const TABS: { id: Tab; label: string }[] = [
  { id: 'installed', label: 'Installed' },
  { id: 'browse', label: 'Browse' },
  { id: 'built-in', label: 'Built-in' },
];

export function PluginSettings() {
  const [tab, setTab] = useState<Tab>('installed');
  return (
    <>
      <div className="seg plugin-tabs" role="tablist" aria-label="Plugins">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'installed' ? <InstalledPlugins onBrowse={() => setTab('browse')} /> : tab === 'browse' ? <BrowsePlugins /> : <BuiltInFeatures />}
    </>
  );
}

/** Compares dotted versions ("1.10.0" > "1.9.2"); text parts compare as text. */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split(/[.-]/);
  const pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0';
    const y = pb[i] ?? '0';
    const nx = Number(x);
    const ny = Number(y);
    const c = Number.isFinite(nx) && Number.isFinite(ny) ? nx - ny : x.localeCompare(y);
    if (c) return c > 0;
  }
  return false;
}

function BrowsePlugins() {
  const plugins = useStore((s) => s.plugins);
  const enabled = useStore((s) => s.pluginsEnabled);
  const [list, setList] = useState<CatalogEntry[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const load = (refresh = false) => {
    setError('');
    api()
      .plugins.catalog(refresh)
      .then(setList)
      .catch((err) => setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)));
  };
  useEffect(() => load(), []);
  const installed = new Map(plugins.filter((p) => p.manifest).map((p) => [p.manifest!.id, p]));
  const q = query.trim().toLowerCase();
  const shown = (list ?? []).filter((e) => !q || [e.name, e.description, e.author, ...e.tags].join(' ').toLowerCase().includes(q));

  const install = async (e: CatalogEntry, update: boolean) => {
    setBusy(e.id);
    try {
      await api().plugins.installFromCatalog(e.id);
      await loadPlugins();
      const p = getState().plugins.find((x) => x.manifest?.id === e.id);
      if (update) toast({ tone: 'success', title: `${e.name} is updated to v${e.version}` });
      else if (p) confirmEnable(p);
      else toast({ tone: 'success', title: `${e.name} is installed`, body: 'Turn it on in Installed.' });
    } catch (err) {
      errorToast(`Couldn't install ${e.name}`, err);
    } finally {
      setBusy('');
    }
  };

  return (
    <SettingsGroup
      title="Browse plugins"
      description="Plugins from the Basalt plugin list on GitHub. Basalt checks every file of a plugin against the list before it installs it. A plugin starts off, and you choose what it can touch when you turn it on."
    >
      <div className="plugin-search">
        <SearchField placeholder="Search plugins" value={query} onChange={(e) => setQuery(e.target.value)} shortcut={null} />
        <Button size="sm" variant="quiet" onClick={() => load(true)}>
          Refresh
        </Button>
      </div>
      {error ? (
        <SettingRow label="Couldn't load the plugin list" description={error}>
          <Button size="sm" variant="secondary" onClick={() => load(true)}>
            Try again
          </Button>
        </SettingRow>
      ) : !list ? (
        <SettingRow label="Loading the plugin list…" />
      ) : shown.length ? (
        shown.map((e) => {
          const have = installed.get(e.id);
          const haveVersion = have?.manifest?.version ?? '';
          const update = !!have && newerVersion(e.version, haveVersion);
          const can = e.permissions.length ? `Asks to ${e.permissions.map((x) => PERMISSION_TEXT[x].toLowerCase()).join(' and ')}.` : 'Needs no access to your notes.';
          return (
            <SettingRow
              key={e.id}
              label={e.name}
              description={[e.description, `v${e.version}${e.author ? ` by ${e.author}` : ''}${e.panel ? ', with a panel' : ''}. ${can}`].filter(Boolean).join(' ')}
            >
              {have && !update ? (
                <Button size="sm" variant="quiet" disabled>
                  {enabled[e.id] ? 'Installed, on' : 'Installed'}
                </Button>
              ) : (
                <Button size="sm" variant={update ? 'secondary' : 'primary'} disabled={!!busy} onClick={() => void install(e, update)}>
                  {busy === e.id ? 'Installing…' : update ? `Update to v${e.version}` : 'Install'}
                </Button>
              )}
            </SettingRow>
          );
        })
      ) : (
        <SettingRow label={q ? 'No plugins match your search' : 'The plugin list is empty'} />
      )}
    </SettingsGroup>
  );
}

function BuiltInFeatures() {
  const on = useFeatures();
  return (
    <SettingsGroup
      title="Built-in features"
      description="Parts of Basalt you can turn off to keep the app simple. A feature that is off hides its commands, panels and settings in this hive. Your notes and files stay as they are."
    >
      {FEATURES.map((f) => (
        <SettingRow key={f.id} label={f.name} description={f.description}>
          <Toggle
            label={`Turn ${f.name} on or off`}
            checked={on(f.id)}
            onChange={(next) => void setFeatureOn(f.id, next).catch((err) => errorToast(`Couldn't change ${f.name}`, err))}
          />
        </SettingRow>
      ))}
    </SettingsGroup>
  );
}

function InstalledPlugins({ onBrowse }: { onBrowse: () => void }) {
  const plugins = useStore((s) => s.plugins);
  const enabled = useStore((s) => s.pluginsEnabled);
  return (
    <>
      <SettingsGroup
        title="Plugins"
        description="Plugins add commands, status text and panels. They live in this hive's .basalt/plugins folder, run in a sandbox without internet access, and can only touch your notes if you allow it."
      >
        {plugins.length ? (
          plugins.map((p) =>
            p.manifest ? (
              <SettingRow
                key={p.folder}
                label={p.manifest.name}
                description={
                  enabled[p.manifest.id] && missingPermissions(p.manifest, enabled[p.manifest.id]).length
                    ? `Paused: this version also asks to ${missingPermissions(p.manifest, enabled[p.manifest.id]).map((x) => PERMISSION_TEXT[x].toLowerCase()).join(' and ')}. Turn it off and on to allow that.`
                    : describe(p)
                }
              >
                <span className="hotkey-cell">
                  <Toggle
                    label={`Turn ${p.manifest.name} on or off`}
                    checked={!!enabled[p.manifest.id]}
                    onChange={(on) => (on ? confirmEnable(p) : void setPluginEnabled(p, false))}
                  />
                  <Button size="sm" variant="quiet" aria-label={`Remove ${p.manifest.name}`} onClick={() => void removePlugin(p)}>
                    Remove
                  </Button>
                </span>
              </SettingRow>
            ) : (
              <SettingRow key={p.folder} label={p.folder} description={`Can't load: ${p.error}`}>
                <Button size="sm" variant="quiet" onClick={() => void removePlugin(p)}>
                  Remove
                </Button>
              </SettingRow>
            ),
          )
        ) : (
          <SettingRow label="No plugins yet" description="Find one in Browse, install one from a folder, or ask your AI agent to write one (see docs/plugins.md).">
            <Button size="sm" variant="secondary" onClick={onBrowse}>
              Browse plugins
            </Button>
          </SettingRow>
        )}
      </SettingsGroup>
      <SettingsGroup title="Manage">
        <SettingRow label="Install from a folder" description="Copies a plugin folder (with its manifest.json) into this hive. It starts off.">
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              try {
                const id = await api().plugins.install();
                if (id) {
                  await loadPlugins();
                  toast({ tone: 'success', title: 'Plugin installed', body: 'Turn it on below.' });
                }
              } catch (err) {
                errorToast("Couldn't install that plugin", err);
              }
            }}
          >
            Choose folder…
          </Button>
        </SettingRow>
        <SettingRow label="Plugins folder" description="Reload after adding or changing plugin files.">
          <span className="hotkey-cell">
            <Button size="sm" variant="quiet" onClick={() => void api().plugins.reveal()}>
              Open folder
            </Button>
            <Button size="sm" variant="quiet" onClick={() => void loadPlugins().then(() => toast({ tone: 'neutral', title: 'Plugins reloaded' }))}>
              Reload
            </Button>
          </span>
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
