// Settings → AI agent: the assistant that runs inside Basalt, and the models it can use.
// Settings → Connect with MCP: use the AI app you already have (Claude Desktop, Claude Code, Codex)
// on this hive instead, with no API key.
import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Select, SettingRow, SettingsGroup, Toggle } from '@basalt/ui';
import { setFeatureOn, useFeatures } from '../lib/features';
import type { AiSettings, ClaudeConsoleStatus, LocalModels, ProviderSettings } from '../../shared/api';
import { api, errorToast } from '../lib/actions';
import { setAiSettings, usableProviders, useAiSettings } from '../lib/aiSettings';
import { COMMANDS, formatHotkey, hotkeyFor } from '../lib/commands';
import { setState, toast, updateToast, dismissToast } from '../lib/store';
import { ConnectApps } from './ConnectSettings';
import { CopyBlock, TextSetting } from './SettingControls';

export const DOCS_URL = 'https://nabhyaraj-sonagara.github.io/Basalt/docs/';
const openDocs = (anchor: string) => void api().app.openExternal(`${DOCS_URL}#${anchor}`);

type Preset = Awaited<ReturnType<typeof window.basalt.ai.presets>>[number];


/** Instances made from a preset: "claude", "claude-lx3k2", … */
const instancesOf = (ai: AiSettings, presetId: string) => ai.providers.filter((p) => p.id === presetId || p.id.startsWith(`${presetId}-`));

/** " (open it with Ctrl+J)", following the user's own hotkey for the assistant. */
function assistantKey(): string {
  const cmd = COMMANDS.find((c) => c.id === 'assistant');
  const key = cmd ? formatHotkey(hotkeyFor(cmd)) : '';
  return key ? ` (open it with ${key})` : '';
}

function showProvider(id: string) {
  // After the dialog closes and the card renders.
  setTimeout(() => {
    const card = document.getElementById(`provider-${id}`);
    card?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    (card?.querySelector<HTMLInputElement>('input[type="password"]') ?? card?.querySelector<HTMLInputElement>('input'))?.focus({ preventScroll: true });
  }, 50);
}

/**
 * Claude Console sign-in: the user runs `ant auth login` once in a terminal and the
 * Anthropic SDK uses it whenever no key is saved. Billed to their Claude Console
 * (API) account. This is not a claude.ai login; plans are used through Connect.
 */
function ClaudeConsoleRow({ status, hasKey, onRefresh }: { status: ClaudeConsoleStatus; hasKey: boolean; onRefresh: () => void }) {
  const where = [status.profile && status.profile !== 'default' ? `profile “${status.profile}”` : null, status.workspaceId ? `workspace ${status.workspaceId}` : null].filter(Boolean).join(', ');
  const billing = 'Billed to your Claude Console account. Max, Ultra and Team plans include monthly API credits you can apply there.';
  if (status.signedIn)
    return (
      <SettingRow
        label="Claude Console sign-in"
        description={`${hasKey ? 'Found, but the saved API key is used instead. Forget the key to use the sign-in.' : `Claude answers without an API key${where ? ` (${where})` : ''}.`} ${billing}`}
        badge="Signed in"
      >
        <Button size="sm" variant="quiet" onClick={onRefresh}>
          Check again
        </Button>
      </SettingRow>
    );
  return (
    <SettingRow
      label="Or sign in with Claude Console"
      description={
        status.cli
          ? `No key needed: run this once in a terminal, approve in your browser, then come back. ${billing}`
          : `No key needed: install Anthropic's ant command-line tool, then run this once in a terminal. ${billing}`
      }
    >
      <span className="hotkey-cell">
        <CopyBlock text={status.loginCommand} />
        {status.cli ? null : (
          <Button size="sm" variant="quiet" onClick={() => void api().app.openExternal(status.docsUrl)}>
            How to install
          </Button>
        )}
        <Button size="sm" variant="quiet" onClick={onRefresh}>
          Check again
        </Button>
      </span>
    </SettingRow>
  );
}

export function ProviderCard({ p, console: consoleStatus, onChange }: { p: ProviderSettings; console?: ClaudeConsoleStatus; onChange: (s: AiSettings) => void }) {
  const [key, setKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const save = (patch: Partial<ProviderSettings>, apiKey?: string | null) =>
    void api()
      .ai.saveProvider({ ...p, ...patch }, apiKey)
      .then((s) => {
        onChange(s);
        // The main process forgets a key when the endpoint moves to another server.
        if (p.hasKey && patch.baseUrl !== undefined && !s.providers.find((x) => x.id === p.id)?.hasKey)
          toast(
            {
              tone: 'neutral',
              title: 'Enter the API key again',
              body: `The endpoint now points at a different server, so the saved ${p.label} key was removed. Keys are only ever sent to the server they were entered for.`,
            },
            9000,
          );
      })
      .catch((e) => errorToast("Couldn't save the provider", e));
  const remove = () =>
    setState({
      prompt: {
        title: `Remove ${p.label}?`,
        label: '',
        value: '',
        message: p.hasKey ? 'Its API key is deleted from this computer.' : 'You can add it again any time.',
        confirm: 'Remove',
        danger: true,
        onSubmit: () =>
          void api()
            .ai.removeProvider(p.id)
            .then(onChange)
            .catch((e) => errorToast(`Couldn't remove ${p.label}`, e)),
      },
    });
  const load = async () => {
    setLoading(true);
    try {
      setModels(await api().ai.listModels(p.id));
    } catch (e) {
      errorToast(`Couldn't list ${p.label} models`, e);
    } finally {
      setLoading(false);
    }
  };
  const needsKey = p.kind !== 'openai-compatible' || !/localhost|127\.0\.0\.1/.test(p.baseUrl ?? '');
  return (
    <div className="provider-card" id={`provider-${p.id}`}>
      <SettingsGroup title={p.label} description={p.baseUrl}>
        <SettingRow label="Name" description="Shown in the agent's model picker.">
          <TextSetting label={`${p.label} name`} value={p.label} onSave={(v) => v && save({ label: v })} />
        </SettingRow>
        {needsKey ? (
          <SettingRow label="API key" description={p.hasKey ? 'Saved. Paste a new key to replace it.' : 'Stored in your system keychain, never in the hive.'} badge={p.hasKey ? 'Saved' : undefined}>
            <span className="hotkey-cell">
              <input
                className="setting-input"
                type="password"
                autoComplete="off"
                aria-label={`${p.label} API key`}
                placeholder={p.hasKey ? '••••••••' : 'Paste key'}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <Button size="sm" variant="secondary" disabled={!key} onClick={() => (save({}, key), setKey(''))}>
                Save
              </Button>
              {p.hasKey ? (
                <Button size="sm" variant="quiet" onClick={() => save({}, null)}>
                  Forget
                </Button>
              ) : null}
            </span>
          </SettingRow>
        ) : null}
        {p.kind === 'anthropic' && consoleStatus ? <ClaudeConsoleRow status={consoleStatus} hasKey={p.hasKey} onRefresh={() => void api().ai.settings().then(onChange)} /> : null}
        {p.kind === 'openai-compatible' ? (
          <SettingRow label="Endpoint">
            <TextSetting label="Endpoint URL" value={p.baseUrl ?? ''} onSave={(v) => save({ baseUrl: v })} />
          </SettingRow>
        ) : null}
        <SettingRow label="Chat model" description={models.length ? `${models.length} models available` : 'Type a model name, or load the list from the provider.'}>
          <span className="hotkey-cell">
            {models.length ? (
              <Select aria-label="Chat model" value={p.model} options={[...(models.includes(p.model) || !p.model ? [] : [p.model]), ...models]} onChange={(e) => save({ model: e.target.value })} />
            ) : (
              <TextSetting label="Chat model" value={p.model} onSave={(v) => save({ model: v })} />
            )}
            <Button size="sm" variant="quiet" disabled={loading || (needsKey && !p.hasKey && !p.signedIn)} onClick={() => void load()}>
              {loading ? 'Loading…' : 'Load models'}
            </Button>
          </span>
        </SettingRow>
        {p.kind === 'anthropic' ? (
          <SettingRow label="Effort" description="How hard Claude thinks before answering. Higher is slower and costs more.">
            <Select value={p.effort ?? 'medium'} options={['low', 'medium', 'high', 'xhigh', 'max']} onChange={(e) => save({ effort: e.target.value as 'medium' })} />
          </SettingRow>
        ) : (
          <SettingRow label="Embedding model" description="Used for semantic search when chosen below.">
            <TextSetting label="Embedding model" value={p.embeddingModel ?? ''} onSave={(v) => save({ embeddingModel: v || undefined })} />
          </SettingRow>
        )}
        <SettingRow label="Remove this provider" tone="danger">
          <Button size="sm" variant="danger" onClick={remove}>
            Remove
          </Button>
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}

/**
 * Adds a provider in one step, so no half-filled cards pile up. If the provider is already set up,
 * it asks first whether to make another instance (another key or endpoint) or edit the existing one.
 */
function AddProviderDialog({ ai, presets, onClose, onAdded }: { ai: AiSettings; presets: Preset[]; onClose: () => void; onAdded: (s: AiSettings, id: string) => void }) {
  const [pick, setPick] = useState(presets[0]?.id ?? 'claude');
  const [step, setStep] = useState<'pick' | 'duplicate' | 'details'>('pick');
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLSelectElement & HTMLInputElement>(null);
  const preset = presets.find((p) => p.id === pick);
  const existing = instancesOf(ai, pick);
  useEffect(() => {
    setTimeout(() => first.current?.focus(), 0);
  }, [step]);
  // Escape closes only this dialog, wherever focus is: catch it before Settings' own handler sees it.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  if (!preset) return null;
  const consoleOk = preset.kind === 'anthropic' && ai.claudeConsole.signedIn;
  const keyRequired = preset.needsKey && !consoleOk;
  const next = () => {
    setName(existing.length ? `${preset.label} ${existing.length + 1}` : preset.label);
    setEndpoint(preset.baseUrl ?? '');
    setModel(preset.model);
    setStep(existing.length ? 'duplicate' : 'details');
  };
  const add = async () => {
    if (keyRequired && !key.trim()) return;
    setBusy(true);
    try {
      const id = existing.length || ai.providers.some((p) => p.id === preset.id) ? `${preset.id}-${Date.now().toString(36)}` : preset.id;
      const s = await api().ai.saveProvider(
        {
          id,
          kind: preset.kind,
          label: name.trim() || preset.label,
          baseUrl: preset.kind === 'openai-compatible' ? endpoint.trim() || preset.baseUrl : preset.baseUrl,
          model: model.trim(),
          embeddingModel: preset.embeddingModel,
          hasKey: false,
        },
        key.trim() || undefined,
      );
      onAdded(s, id);
    } catch (e) {
      errorToast(`Couldn't add ${preset.label}`, e);
      setBusy(false);
    }
  };
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="dialog dialog-provider"
        role="dialog"
        aria-label="Add a provider"
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 'pick') next();
          else if (step === 'details') void add();
        }}
      >
        {step === 'pick' ? (
          <>
            <h2>Add a provider</h2>
            <p>Connect a model for the AI agent. You paste the key here; nothing is created until you click Add.</p>
            <label className="dialog-field">
              <span>Provider</span>
              <select ref={first} className="setting-input" aria-label="Provider" value={pick} onChange={(e) => setPick(e.target.value)}>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                    {instancesOf(ai, p.id).length ? ' (already added)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <div className="dialog-actions">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Next
              </Button>
            </div>
          </>
        ) : step === 'duplicate' ? (
          <>
            <h2>Create a new instance for {preset.label}?</h2>
            <p>
              You already have {existing.length === 1 ? `${preset.label} set up` : `${existing.length} ${preset.label} instances`}. A new instance has its own key, endpoint and model, for example a
              second account. To change the key or model you already have, edit it instead.
            </p>
            <div className="dialog-actions">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  onClose();
                  showProvider(existing[0].id);
                }}
              >
                Edit existing
              </Button>
              <Button type="button" variant="primary" autoFocus onClick={() => setStep('details')}>
                Create new instance
              </Button>
            </div>
          </>
        ) : (
          <>
            <h2>{existing.length ? `New ${preset.label} instance` : `Add ${preset.label}`}</h2>
            {preset.needsKey ? (
              <label className="dialog-field">
                <span>API key{keyRequired ? '' : ' (optional)'}</span>
                <input ref={first} type="password" autoComplete="off" spellCheck={false} aria-label="API key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste key" />
              </label>
            ) : null}
            {preset.kind === 'anthropic' ? (
              <p className="small">
                {consoleOk ? (
                  'Your Claude Console sign-in is used when you leave the key empty.'
                ) : (
                  <>
                    No key? Run <code>ant auth login</code> once in a terminal to sign in with your Claude Console account instead; the Claude card shows how.
                  </>
                )}
              </p>
            ) : null}
            {preset.kind === 'openai-compatible' ? (
              <label className="dialog-field">
                <span>Endpoint</span>
                <input ref={preset.needsKey ? undefined : first} aria-label="Endpoint" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="http://127.0.0.1:1234/v1" />
              </label>
            ) : null}
            <label className="dialog-field">
              <span>Chat model</span>
              <input aria-label="Chat model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="Pick one later with Load models" />
            </label>
            <label className="dialog-field">
              <span>Name</span>
              <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <p className="small">{ai.keychain ? 'Keys are encrypted with your system keychain and stored outside the hive, so they never sync.' : (ai.keychainNote ?? '')}</p>
            <div className="dialog-actions">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy || (keyRequired && !key.trim())}>
                {busy ? 'Adding…' : `Add ${name.trim() || preset.label}`}
              </Button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

/** OpenRouter's browser sign-in: one balance for many models, no key to copy. */
function OpenRouterRow({ onChange }: { onChange: (s: AiSettings) => void }) {
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    setBusy(true);
    try {
      onChange(await api().ai.signInOpenRouter());
      toast({
        tone: 'success',
        title: 'Signed in with OpenRouter',
        body: 'The agent now uses OpenRouter. Pick a model on its card below.',
      });
    } catch (e) {
      errorToast("Couldn't sign in with OpenRouter", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingRow label="Sign in with OpenRouter" description="No key to copy: approve Basalt in your browser. One balance for Claude, GPT, Gemini, Llama and more.">
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void signIn()}>
        {busy ? 'Waiting for the browser…' : 'Sign in'}
      </Button>
    </SettingRow>
  );
}

/** Ollama and LM Studio found on this computer: free, private, no key. */
function LocalModelRows({ onChange }: { onChange: (s: AiSettings) => void }) {
  const [local, setLocal] = useState<LocalModels[] | null>(null);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const scan = () => void api().ai.detectLocal().then(setLocal);
  useEffect(scan, []);
  if (local === null) return null;
  if (!local.length)
    return (
      <SettingRow label="Local models" description="Run Ollama or LM Studio on this computer and Basalt finds them. Free, and nothing leaves your computer.">
        <Button size="sm" variant="quiet" onClick={scan}>
          Look again
        </Button>
      </SettingRow>
    );
  return (
    <>
      {local.map((l) => {
        const model = picks[l.id] ?? l.models[0] ?? '';
        return (
          <SettingRow
            key={l.id}
            label={`${l.label} on this computer`}
            description={`${l.models.length} model${l.models.length === 1 ? '' : 's'}${l.embeddingModels.length ? `, plus ${l.embeddingModels[0]} for search by meaning` : ''}. Runs locally; nothing leaves your computer.`}
          >
            <span className="hotkey-cell">
              {l.models.length ? (
                <Select aria-label={`${l.label} model`} value={model} options={l.models.map((m) => ({ value: m, label: m }))} onChange={(e) => setPicks({ ...picks, [l.id]: e.target.value })} />
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                disabled={!model}
                onClick={() =>
                  void api()
                    .ai.useLocal(l.id, model, l.embeddingModels[0])
                    .then((s) => {
                      onChange(s);
                      toast({
                        tone: 'success',
                        title: `Using ${model} in ${l.label}`,
                      });
                    })
                    .catch((e) => errorToast(`Couldn't use ${l.label}`, e))
                }
              >
                Use
              </Button>
            </span>
          </SettingRow>
        );
      })}
    </>
  );
}

function editConventions() {
  void api()
    .hive.readConfigText('agents.md')
    .then((existing) =>
      setState({
        settingsOpen: null,
        prompt: {
          title: 'Hive conventions',
          label: 'agents.md',
          value: existing ?? '',
          confirm: 'Save',
          multiline: true,
          onSubmit: (v) => void api().hive.writeConfigText('agents.md', v),
        },
      }),
    );
}

/** Settings → AI agent. */
export function AgentSection() {
  const assistantOn = useFeatures()('assistant');
  const ai = useAiSettings();
  const setAi = setAiSettings;
  const [presets, setPresets] = useState<Preset[]>([]);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    void api().ai.settings().then(setAi);
    void api().ai.presets().then(setPresets);
    // Pick up a Claude Console sign-in made in a terminal while Settings was open.
    const refresh = () => void api().ai.settings().then(setAi);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  if (!ai) return null;
  const usable = usableProviders(ai);
  const current = usable.some((p) => p.id === ai.chatProvider) ? ai.chatProvider! : usable[0]?.id;
  const reindex = async () => {
    const t = toast({ tone: 'progress', title: 'Building the semantic index', progress: 0 }, 0);
    const off = api().ai.onIndexProgress(({ done, total }) =>
      updateToast(t, {
        progress: total ? done / total : 1,
        body: `${done} of ${total} notes`,
      }),
    );
    try {
      const { chunks } = await api().ai.reindex();
      updateToast(t, {
        tone: 'success',
        title: 'Semantic index ready',
        body: `${chunks} passages`,
        progress: undefined,
      });
      setTimeout(() => dismissToast(t), 3000);
    } catch (e) {
      dismissToast(t);
      errorToast("Couldn't build the semantic index", e);
    } finally {
      off();
    }
  };
  const embedOptions = [
    { value: 'builtin', label: 'Built in (offline, no setup)' },
    ...ai.providers.filter((p) => p.embeddingModel).map((p) => ({ value: p.id, label: `${p.label} · ${p.embeddingModel}` })),
  ];
  return (
    <>
      <SettingsGroup
        title="Your AI agent"
        description={`The assistant built into Basalt${assistantKey()}. It reads the note you're in, your selection and related notes, answers with links to the notes it used, and can draw mind maps and diagrams. Connect it to any model below.`}
      >
        <SettingRow
          label="AI assistant"
          description={
            assistantOn
              ? 'On. Use it from the Ask AI button at the top right of a note, the Assistant panel, the “AI:” commands, the /Ask AI slash command, or right-click on selected text.'
              : 'Off. The Ask AI button, the Assistant panel, the AI commands and the right-click actions are hidden. Your providers stay set up.'
          }
        >
          <Toggle label="Turn the AI assistant on or off" checked={assistantOn} onChange={(v) => void setFeatureOn('assistant', v)} />
        </SettingRow>
        <SettingRow
          label="Agent model"
          description={usable.length ? 'The assistant panel has the same picker.' : 'Nothing connected yet. Add a provider, sign in with OpenRouter or use a local model below.'}
        >
          {usable.length ? (
            <Select
              aria-label="Agent model"
              value={current}
              options={usable.map((p) => ({
                value: p.id,
                label: `${p.label} · ${p.model}`,
              }))}
              onChange={(e) => void api().ai.setChatProvider(e.target.value).then(setAi)}
            />
          ) : (
            <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
              Add provider…
            </Button>
          )}
        </SettingRow>
        <SettingRow label="Prefer the AI app you already pay for?" description="Claude Desktop, Claude Code and Codex can work on this hive directly, with no API key.">
          <Button size="sm" variant="quiet" onClick={() => setState({ settingsOpen: 'mcp' })}>
            Connect with MCP
          </Button>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Providers" description="Claude, OpenAI, Gemini, OpenRouter, Groq, Mistral, or any OpenAI-compatible server, including local models.">
        <SettingRow label="Add a provider" description="With an API key, or a Claude Console sign-in for Claude.">
          <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
            Add provider…
          </Button>
        </SettingRow>
        <OpenRouterRow onChange={setAi} />
        <LocalModelRows onChange={setAi} />
        {!ai.keychain ? (
          <SettingRow label="System keychain unavailable" description={ai.keychainNote ?? 'Keys you enter are kept only until you quit Basalt.'} tone="danger">
            <Icon name="warning" />
          </SettingRow>
        ) : null}
      </SettingsGroup>
      {ai.providers.map((p) => (
        <ProviderCard key={p.id} p={p} console={ai.claudeConsole} onChange={setAi} />
      ))}
      <SettingsGroup title="Semantic search" description="Finds notes by meaning and suggests links. The built-in model runs offline; a provider's embedding model understands meaning better.">
        <SettingRow label="Embeddings from">
          <Select value={ai.embeddings} options={embedOptions} onChange={(e) => void api().ai.setEmbeddings(e.target.value).then(setAi)} />
        </SettingRow>
        <SettingRow label="Rebuild the index" description="Runs automatically as notes change.">
          <Button size="sm" variant="secondary" onClick={() => void reindex()}>
            Rebuild
          </Button>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Hive conventions">
        <SettingRow label=".basalt/agents.md" description="How this hive is organised, in your words. The AI agent and apps you connect with MCP both read it.">
          <Button size="sm" variant="secondary" onClick={editConventions}>
            Edit
          </Button>
        </SettingRow>
        <SettingRow label="Documentation" description="Everything the agent can do, and how keys are kept safe.">
          <Button size="sm" variant="quiet" onClick={() => openDocs('ai-agent')}>
            Learn more
          </Button>
        </SettingRow>
      </SettingsGroup>
      {adding ? (
        <AddProviderDialog
          ai={ai}
          presets={presets}
          onClose={() => setAdding(false)}
          onAdded={(s, id) => {
            setAi(s);
            setAdding(false);
            const added = s.providers.find((p) => p.id === id);
            toast({
              tone: 'success',
              title: `Added ${added?.label ?? 'the provider'}`,
              body: added?.model ? undefined : 'Pick a chat model on its card.',
            });
            showProvider(id);
          }}
        />
      ) : null}
    </>
  );
}

/** Settings → Connect with MCP. */
export function McpSection() {
  return (
    <>
      <SettingsGroup
        title="Connect with MCP"
        description="Use the AI app you already pay for instead of the built-in agent. Basalt runs as an MCP server in the background, so the app can search, read and write this hive with your own plan. No API key and nothing to paste."
      >
        <SettingRow
          label="How it works"
          description="Click Connect next to your app, then restart that app. It can create, edit and rename notes but has no delete tool, and it follows .basalt/agents.md."
        >
          <Button size="sm" variant="quiet" onClick={() => openDocs('connect-with-mcp')}>
            Learn more
          </Button>
        </SettingRow>
      </SettingsGroup>
      <ConnectApps />
      <SettingsGroup title="Other apps and the command line">
        <SettingRow
          label="Cursor, VS Code, Windsurf and other MCP apps"
          description="Set up by hand with a config snippet, or script your hive with the basalt command. Both are in the documentation."
        >
          <Button size="sm" variant="secondary" onClick={() => openDocs('mcp-manual')}>
            Open the guide
          </Button>
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
