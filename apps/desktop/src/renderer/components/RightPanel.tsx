import { LabeledToggle } from './LabeledToggle';
import { CardInfoPanel } from './CardInfo';
import { useEffect, useState } from 'react';
import { Button, EmptyState, Icon, Toggle, type IconName } from '@basalt/ui';
import { splitFrontmatter, inferType, parseNote, type Backlink, type UnlinkedMention } from '@basalt/core/browser';
import type { SemanticHit } from '@basalt/ai/types-only';
import { LocalComb } from './CombView';
import { plainSnippet } from './Sidebar';
import { Assistant } from './Assistant';
import { useAppearance } from '../lib/appearance';
import { api, errorToast, openPath } from '../lib/actions';
import { activeTab, getState, noteTitle, setState, toast, useStore, type RightView } from '../lib/store';
import { PLUGIN_SANDBOX, pluginUrl, registerPluginWindow } from '../lib/plugins';
import { ObsidianSlot } from './ObsidianSlot';
import { panelAllowed, useFeatures } from '../lib/features';

function useActiveNotePath(): string | null {
  return useStore((s) => {
    const t = activeTab(s);
    return t?.kind === 'note' || t?.kind === 'canvas' ? t.path : null;
  });
}

function Backlinks({ path }: { path: string }) {
  const version = useStore((s) => s.version);
  const [linked, setLinked] = useState<Backlink[]>([]);
  const [unlinked, setUnlinked] = useState<UnlinkedMention[]>([]);
  const [showUnlinked, setShowUnlinked] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.all([api().hive.backlinks(path), api().hive.unlinked(path)]).then(([a, b]) => {
      if (!live) return;
      setLinked(a);
      setUnlinked(b);
    });
    return () => {
      live = false;
    };
  }, [path, version]);

  const linkMention = async (m: UnlinkedMention) => {
    try {
      const text = await api().hive.read(m.source);
      const found = text.slice(m.start, m.end);
      const linktext = getState().resolver.linktextFor(path, m.source);
      const replacement = found.toLowerCase() === linktext.toLowerCase() && found === linktext ? `[[${linktext}]]` : `[[${linktext}|${found}]]`;
      await api().hive.write(m.source, text.slice(0, m.start) + replacement + text.slice(m.end));
      toast({ tone: 'success', title: `Linked from ${noteTitle(m.source)}` });
    } catch (err) {
      errorToast("Couldn't add the link", err);
    }
  };

  const groups = new Map<string, Backlink[]>();
  for (const b of linked) groups.set(b.source, [...(groups.get(b.source) ?? []), b]);

  return (
    <div className="panel-section">
      <div className="panel-label">Linked · {groups.size}</div>
      {groups.size ? (
        [...groups.entries()].map(([src, items]) => (
          <button key={src} className="back-card" onClick={() => openPath(src, { line: items[0].link.line })}>
            <b>{noteTitle(src)}</b>
            {items.slice(0, 3).map((b, i) => (
              <span key={i} className="back-context">
                {b.context.length > 160 ? b.context.slice(0, 160) + '…' : b.context}
              </span>
            ))}
          </button>
        ))
      ) : (
        <p className="muted pad">No notes link here yet.</p>
      )}
      <div className="panel-label row">
        <span>Unlinked mentions · {unlinked.length}</span>
        <LabeledToggle label="Show" checked={showUnlinked} onChange={setShowUnlinked} />
      </div>
      {showUnlinked
        ? unlinked.slice(0, 50).map((m, i) => (
            <div key={i} className="back-card mention">
              <button className="plain" onClick={() => openPath(m.source, { line: m.line })}>
                <b>{noteTitle(m.source)}</b>
                <span className="back-context">{m.context.slice(0, 160)}</span>
              </button>
              <Button size="sm" variant="secondary" icon="wikilink" onClick={() => void linkMention(m)}>
                Link
              </Button>
            </div>
          ))
        : null}
    </div>
  );
}

function Outline({ path }: { path: string }) {
  const note = useStore((s) => s.notesByPath.get(path));
  if (!note?.headings.length) return <EmptyState compact icon="note" title="No headings">Add headings with # to outline this note.</EmptyState>;
  const min = Math.min(...note.headings.map((h) => h.level));
  return (
    <ol className="outline">
      {note.headings.map((h, i) => (
        <li key={i} style={{ paddingLeft: (h.level - min) * 14 }}>
          <button onClick={() => openPath(path, { line: h.line })}>{h.text}</button>
        </li>
      ))}
    </ol>
  );
}

/** Links from this note to other notes, as in Obsidian's Outgoing links panel. */
function Outgoing({ path }: { path: string }) {
  const version = useStore((s) => s.version);
  const resolver = useStore((s) => s.resolver);
  const [links, setLinks] = useState<{ target: string; resolved: string | null; line: number }[] | null>(null);
  useEffect(() => {
    let live = true;
    void api()
      .hive.read(path)
      .then((text) => {
        if (!live) return;
        const seen = new Set<string>();
        const out: { target: string; resolved: string | null; line: number }[] = [];
        const meta = parseNote(text);
        for (const l of [...meta.links, ...meta.embeds]) {
          const resolved = resolver.resolve(l.target, path);
          const key = resolved ?? `?${l.target}`;
          if (!l.target || seen.has(key)) continue;
          seen.add(key);
          out.push({ target: l.target, resolved, line: l.line });
        }
        setLinks(out);
      })
      .catch(() => live && setLinks([]));
    return () => {
      live = false;
    };
  }, [path, version, resolver]);
  if (!links) return null;
  if (!links.length) return <EmptyState compact icon="wikilink" title="No links">This note does not link to other notes.</EmptyState>;
  const found = links.filter((l) => l.resolved);
  const missing = links.filter((l) => !l.resolved);
  return (
    <div className="panel-section">
      <div className="panel-label">Links · {found.length}</div>
      {found.map((l) => (
        <button key={l.resolved} className="back-card" onClick={() => openPath(l.resolved!)}>
          <b>{noteTitle(l.resolved)}</b>
        </button>
      ))}
      {missing.length ? <div className="panel-label">Notes not created yet · {missing.length}</div> : null}
      {missing.map((l) => (
        <button key={`?${l.target}`} className="back-card muted" title="Go to the link in this note" onClick={() => openPath(path, { line: l.line })}>
          <b>{l.target}</b>
        </button>
      ))}
    </div>
  );
}

function valueToString(v: unknown): string {
  if (v == null) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function Properties({ path }: { path: string }) {
  const version = useStore((s) => s.version);
  const [fm, setFm] = useState<Record<string, unknown> | null>(null);
  const [newKey, setNewKey] = useState('');
  useEffect(() => {
    let live = true;
    void api()
      .hive.read(path)
      .then((t) => {
        if (live) setFm(splitFrontmatter(t).frontmatter);
      });
    return () => {
      live = false;
    };
  }, [path, version]);
  if (!fm) return null;
  const save = (changes: Record<string, unknown>) => void api().hive.setProperties(path, changes).catch((e) => errorToast("Couldn't save the property", e));
  const parseValue = (key: string, raw: string, old: unknown): unknown => {
    const type = inferType(key, old);
    if (type === 'list' || type === 'tags' || type === 'aliases') return raw.split(',').map((s) => s.trim()).filter(Boolean);
    if (type === 'number') return raw.trim() === '' ? null : Number(raw);
    return raw;
  };
  return (
    <div className="properties">
      {Object.entries(fm).map(([k, v]) => {
        const type = inferType(k, v);
        return (
          <div key={k} className="prop-row">
            <label className="prop-key" htmlFor={`prop-${k}`} title={type}>
              {k}
            </label>
            {type === 'checkbox' ? (
              <Toggle id={`prop-${k}`} checked={!!v} onChange={(c) => save({ [k]: c })} />
            ) : (
              <input
                id={`prop-${k}`}
                className="prop-input"
                type={type === 'date' ? 'date' : type === 'number' ? 'number' : 'text'}
                defaultValue={valueToString(v)}
                key={`${k}:${valueToString(v)}`}
                onBlur={(e) => {
                  if (e.target.value !== valueToString(v)) save({ [k]: parseValue(k, e.target.value, v) });
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
            )}
            <Button size="sm" variant="quiet" icon="close" aria-label={`Remove ${k}`} onClick={() => save({ [k]: undefined })} />
          </div>
        );
      })}
      <form
        className="prop-row add"
        onSubmit={(e) => {
          e.preventDefault();
          const k = newKey.trim();
          if (!k || k in fm) return;
          save({ [k]: '' });
          setNewKey('');
        }}
      >
        <input className="prop-input" placeholder="Add a property" value={newKey} onChange={(e) => setNewKey(e.target.value)} aria-label="New property name" />
        <Button size="sm" variant="secondary" type="submit" disabled={!newKey.trim()}>
          Add
        </Button>
      </form>
    </div>
  );
}

function Related({ path }: { path: string }) {
  const version = useStore((s) => s.version);
  const [hits, setHits] = useState<SemanticHit[] | null>(null);
  const [unlinkedOnly, setUnlinkedOnly] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setError(null);
    const t = setTimeout(() => {
      api()
        .ai.related(path, unlinkedOnly)
        .then((h) => live && setHits(h))
        .catch((e) => live && setError((e as Error).message));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [path, unlinkedOnly, version]);
  const addLink = async (target: string) => {
    const text = await api().hive.read(path);
    const linktext = getState().resolver.linktextFor(target, path);
    await api().hive.write(path, `${text.replace(/\s*$/, '')}\n\n- Related: [[${linktext}]]\n`);
    toast({ tone: 'success', title: `Linked ${noteTitle(target)}` });
  };
  return (
    <div className="panel-section">
      <div className="panel-label row">
        <span>Similar notes</span>
        <LabeledToggle label="Not linked yet" checked={unlinkedOnly} onChange={setUnlinkedOnly} />
      </div>
      {error ? <p className="muted pad">{error}</p> : null}
      {hits?.length === 0 ? <p className="muted pad">Nothing similar yet.</p> : null}
      {hits?.map((h) => (
        <div key={h.path} className="back-card mention">
          <button className="plain" onClick={() => openPath(h.path)}>
            <b>{h.title}</b>
            <span className="back-context">{plainSnippet(h.snippet)}</span>
          </button>
          <Button size="sm" variant="quiet" icon="wikilink" aria-label={`Link ${h.title}`} onClick={() => void addLink(h.path)} />
        </div>
      ))}
    </div>
  );
}

function PluginPanel({ id, name, panel }: { id: string; name: string; panel: string }) {
  const [unregister, setUnregister] = useState<(() => void) | null>(null);
  useEffect(() => () => unregister?.(), [unregister]);
  return (
    <section className="plugin-panel">
      <div className="panel-label">{name}</div>
      <iframe
        sandbox={PLUGIN_SANDBOX}
        title={`${name} panel`}
        data-plugin={id}
        ref={(el) => {
          // Register the window before the panel's scripts can message us.
          if (el && !unregister) setUnregister(() => registerPluginWindow(el.contentWindow, id));
        }}
        src={pluginUrl(id, panel)}
      />
    </section>
  );
}

function PluginPanels() {
  const plugins = useStore((s) => s.plugins);
  const enabled = useStore((s) => s.pluginsEnabled);
  const obsidian = useStore((s) => s.obsidian);
  const shown = plugins.filter((p) => p.manifest?.panel && enabled[p.manifest.id]);
  const views = Object.entries(obsidian).filter(([id, r]) => r.view && enabled[id]);
  if (!shown.length && !views.length)
    return (
      <EmptyState compact icon="command" title="No plugin panels">
        Turn on a plugin that has a panel in Settings → Plugins.
      </EmptyState>
    );
  return (
    <div className="plugin-panels">
      {shown.map((p) => (
        <PluginPanel key={p.manifest!.id} id={p.manifest!.id} name={p.manifest!.name} panel={p.manifest!.panel!} />
      ))}
      {views.map(([id, r]) => (
        <section key={`obsidian-${id}`} className="plugin-panel obsidian-view">
          <div className="panel-label">{r.view!.title}</div>
          <ObsidianSlot id={id} surface="view" label={r.view!.title} />
        </section>
      ))}
    </div>
  );
}

/**
 * Right-sidebar panels. Core panels show by default. Extra panels show only when you turn
 * them on in Settings → Appearance, or when a command opens them. Card info and Plugins
 * show only when they have content.
 */
export const PANELS: { id: RightView; icon: IconName; label: string; group: 'core' | 'extra' | 'auto' }[] = [
  { id: 'backlinks', icon: 'backlinks', label: 'Backlinks', group: 'core' },
  { id: 'outline', icon: 'note', label: 'Outline', group: 'core' },
  { id: 'outgoing', icon: 'wikilink', label: 'Outgoing links', group: 'extra' },
  { id: 'properties', icon: 'tag', label: 'Properties', group: 'extra' },
  { id: 'comb', icon: 'comb', label: 'Comb', group: 'extra' },
  { id: 'related', icon: 'search', label: 'Related', group: 'extra' },
  // Opens by itself when you ask the AI (Mod+J, /Ask AI or right-click); can also stay in the bar.
  { id: 'assistant', icon: 'highlight', label: 'Assistant', group: 'extra' },
  { id: 'card', icon: 'info', label: 'Card info', group: 'auto' },
  { id: 'plugins', icon: 'command', label: 'Plugins', group: 'auto' },
];

export function RightPanel() {
  const view = useStore((s) => s.rightView);
  const path = useActiveNotePath();
  const isNote = useStore((s) => activeTab(s)?.kind === 'note');
  const { hiddenPanels, extraPanels } = useAppearance();
  const hasPluginPanels = useStore(
    (s) => s.plugins.some((p) => p.manifest?.panel && s.pluginsEnabled[p.manifest.id]) || Object.entries(s.obsidian).some(([id, r]) => r.view && s.pluginsEnabled[id]),
  );
  const hasCard = useStore((s) => !!s.focusCard);
  useFeatures();
  const shown = (p: (typeof PANELS)[number]) => {
    if (!panelAllowed(p.id)) return false;
    if (p.id === view) return true;
    if (p.group === 'core') return !hiddenPanels.includes(p.id);
    if (p.group === 'extra') return extraPanels.includes(p.id);
    return p.id === 'plugins' ? hasPluginPanels : hasCard;
  };
  const panels = PANELS.filter(shown);
  const body = () => {
    if (view === 'plugins') return <PluginPanels />;
    if (view === 'card') return <CardInfoPanel />;
    if (view === 'assistant') return <Assistant notePath={isNote ? path : null} />;
    if (view === 'comb') return <LocalComb path={path} />;
    if (!path || !isNote) return <EmptyState compact icon="note" title="No note open">Open a note to see its details.</EmptyState>;
    if (view === 'backlinks') return <Backlinks path={path} />;
    if (view === 'outline') return <Outline path={path} />;
    if (view === 'outgoing') return <Outgoing path={path} />;
    if (view === 'properties') return <Properties path={path} />;
    return <Related path={path} />;
  };
  return (
    <aside className="right-panel" aria-label="Note details">
      <div className="side-views" role="tablist" aria-label="Panels">
        {panels.map((p) => (
          <button key={p.id} role="tab" aria-selected={view === p.id} className={`side-view${view === p.id ? ' on' : ''}`} title={p.label} onClick={() => setState({ rightView: p.id })}>
            <Icon name={p.icon} size={16} label={p.label} />
          </button>
        ))}
        <button type="button" className="side-view side-collapse" title="Hide right sidebar" aria-label="Hide right sidebar" onClick={() => setState({ rightOpen: false })}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
      </div>
      <div className="panel-body">{body()}</div>
    </aside>
  );
}
