import { LabeledToggle } from './LabeledToggle';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, EmptyState, Select, Tag } from '@basalt/ui';
import type { ChatEvent } from '../../shared/api';
import { setAiSettings, usableProviders, useAiSettings } from '../lib/aiSettings';
import { api, createNote, errorToast, openLink, openPath } from '../lib/actions';
import { renderNoteHtml } from '../lib/render';
import { getState, noteTitle, setState, toast, useStore } from '../lib/store';
import { editorFor } from './Editor';
import { HexRoller } from './HexRoller';
import { splitThinking } from '../lib/thinking';
import { AI_ACTIONS, currentTarget, onAsk, putAnswer, takeAsk, type AskTarget } from '../lib/assistant';

const HINTS = { note: ['ai-summarise', 'ai-links'], selection: ['ai-improve', 'ai-explain'] } as const;

interface Msg {
  role: 'user' | 'assistant';
  content: string;
  sources?: string[];
  error?: string;
  pending?: boolean;
  /** The note text the request was about, so the answer can replace the selection. */
  target?: AskTarget;
}

// The conversation lives outside React so it survives switching panels.
let messages: Msg[] = [];
let streamingId: string | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const setMessages = (m: Msg[]) => {
  messages = m;
  emit();
};
const useMessages = () => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => messages);

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  api().ai.onChat((e: ChatEvent) => {
    if (e.id !== streamingId) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant') return;
    if (e.type === 'delta') setMessages([...messages.slice(0, -1), { ...last, content: last.content + e.text }]);
    else if (e.type === 'done') {
      streamingId = null;
      setMessages([...messages.slice(0, -1), { ...last, pending: false, sources: e.sources }]);
    } else {
      streamingId = null;
      setMessages([...messages.slice(0, -1), { ...last, pending: false, error: e.message }]);
    }
  });
}

function markdownBlocks(text: string): string[] {
  return [...text.matchAll(/```(?:markdown|md)\n([\s\S]*?)```/g)].map((m) => m[1].trimEnd());
}

/** "qwen3-8b · LM Studio": the model first, since the panel is narrow and it is what changes most. */
function modelLabel(p: { label: string; model: string }): string {
  const model = p.model.split('/').pop() || p.model;
  return `${model} · ${p.label.replace(/\s*\(local\)$/i, '')}`;
}

function AssistantMessage({ m, notePath }: { m: Msg; notePath: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const { text, thinking } = splitThinking(m.content);
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = renderNoteHtml(text, notePath ?? '');
  }, [text, notePath]);
  const fenced = m.pending ? [] : markdownBlocks(text);
  // A plain answer gets buttons only when it answers a selection (so it can replace it).
  const blocks = fenced.length || m.pending || m.error || !text.trim() || !m.target?.text ? fenced : [text.trim()];
  const waiting = !!m.pending && (!text.trim() || thinking);
  const canReplace = !!m.target?.text && m.target.path === notePath;
  const replace = (b: string) => {
    const r = putAnswer(b, m.target, 'replace');
    if (r === 'moved') toast({ tone: 'danger', title: "The selected text changed, so it wasn't replaced", body: 'Use Insert into note instead.' });
    else if (r === 'no-editor') toast({ tone: 'danger', title: 'Open the note to replace the text' });
  };
  const insert = (text: string) => {
    if (m.target && m.target.path === notePath && putAnswer(text, m.target, 'insert') === 'done') return;
    const tab = getState().panes.flatMap((p) => p.tabs).find((t) => t.path === notePath && t.kind === 'note');
    const view = tab ? editorFor(tab.id) : undefined;
    if (view) {
      const pos = view.state.selection.main.head;
      view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length } });
      view.focus();
    } else if (notePath) {
      void api().hive.read(notePath).then((t) => api().hive.write(notePath, `${t.replace(/\s*$/, '')}\n\n${text}\n`));
      toast({ tone: 'success', title: `Added to ${noteTitle(notePath)}` });
    }
  };
  return (
    <div className="msg msg-assistant">
      <div
        ref={ref}
        className="prose msg-body"
        hidden={!text.trim()}
        onClick={(e) => {
          const link = (e.target as HTMLElement).closest<HTMLElement>('a[data-target], a[data-external]');
          if (!link) return;
          e.preventDefault();
          if (link.dataset.external) void api().app.openExternal(link.dataset.external);
          else void openLink(link.dataset.target ?? '', link.dataset.subpath || undefined, notePath ?? '', {});
        }}
      />
      {waiting ? <HexRoller /> : null}
      {m.error ? <div className="msg-error">{m.error}</div> : null}
      {blocks.map((b, i) => (
        <div key={i} className="msg-actions">
          <span className="muted">{fenced.length ? `Draft ${blocks.length > 1 ? i + 1 : ''}` : 'Answer'}</span>
          {canReplace ? (
            <Button size="sm" variant="primary" onClick={() => replace(b)}>
              Replace selection
            </Button>
          ) : null}
          {notePath ? (
            <Button size="sm" variant="secondary" onClick={() => insert(b)}>
              Insert into note
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="quiet"
            onClick={async () => {
              const title = /^#\s+(.+)$/m.exec(b)?.[1]?.replace(/[\\/:*?"<>|#^[\]]/g, '-') ?? 'Assistant draft';
              const p = await createNote(title, { text: b });
              if (p) openPath(p, { newTab: true });
            }}
          >
            Save as new note
          </Button>
        </div>
      ))}
      {m.sources?.length ? (
        <div className="msg-sources">
          <span className="muted">From your hive:</span>
          {m.sources.map((s) => (
            <Tag key={s} tone="stone" onClick={() => openPath(s)}>
              {noteTitle(s)}
            </Tag>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function Assistant({ notePath }: { notePath: string | null }) {
  const settings = useAiSettings();
  const msgs = useMessages();
  const selection = useStore((s) => s.selection);
  const [input, setInput] = useState('');
  const [useNote, setUseNote] = useState(true);
  const [useHive, setUseHive] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);

  const sendRef = useRef<((text?: string) => Promise<void>) | null>(null);
  const [, bump] = useState(0);
  useEffect(() => {
    listen();
    void api().ai.settings().then(setAiSettings);
    return onAsk(() => bump((n) => n + 1));
  }, []);
  // A request from Mod+J, a command or the right-click menu (see lib/assistant.ts).
  useEffect(() => {
    if (!settings || !usableProviders(settings).length || !sendRef.current) return;
    const ask = takeAsk();
    if (!ask) return;
    if (ask.send) void sendRef.current(ask.prompt);
    else if (ask.prompt) setInput(ask.prompt);
  });
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [msgs]);

  if (!settings) return null;
  const chatProviders = usableProviders(settings);
  if (!chatProviders.length) {
    return (
      <EmptyState
        compact
        icon="highlight"
        title="Connect a model"
        actions={
          <Button variant="primary" onClick={() => setState({ settingsOpen: 'agent' })}>
            Set up the AI agent
          </Button>
        }
      >
        Connect the built-in agent to Claude, OpenAI, Gemini, OpenRouter or a local model in Ollama or LM Studio. Or use your own AI app instead: Settings → Connect with MCP.
      </EmptyState>
    );
  }
  const providerId = chatProviders.some((p) => p.id === settings.chatProvider) ? settings.chatProvider! : chatProviders[0].id;
  const current = chatProviders.find((p) => p.id === providerId);
  const streaming = msgs.some((m) => m.pending);

  const send = async (asked?: string) => {
    const text = (asked ?? input).trim();
    if (!text || messages.some((m) => m.pending)) return;
    setInput('');
    const history = [...messages.filter((m) => !m.error), { role: 'user' as const, content: text }];
    const target = useNote ? currentTarget(notePath) : undefined;
    setMessages([...history, { role: 'assistant', content: '', pending: true, target }]);
    const id = `c${Date.now()}`;
    streamingId = id;
    try {
      await api().ai.chat({
        id,
        providerId,
        messages: history.map((m) => ({ role: m.role, content: m.role === 'assistant' ? splitThinking(m.content).text : m.content })),
        context: { notePath: useNote && notePath ? notePath : undefined, selection: selection || undefined, useHive },
      });
    } catch (err) {
      errorToast('The assistant could not start', err);
    }
  };
  sendRef.current = send;

  return (
    <div className="assistant">
      <div className="assistant-head">
        <Select
          aria-label="Model"
          value={providerId}
          title={current ? `${current.label} · ${current.model}` : undefined}
          options={chatProviders.map((p) => ({ value: p.id, label: modelLabel(p) }))}
          onChange={(e) => void api().ai.setChatProvider(e.target.value).then(setAiSettings)}
        />
        <Button size="sm" variant="quiet" disabled={!msgs.length || streaming} onClick={() => setMessages([])}>
          Clear
        </Button>
      </div>
      <div className="assistant-msgs" ref={scroller} aria-live="polite">
        {!msgs.length ? (
          <div className="assistant-hints">
            <p className="muted">Ask about this note or your whole hive. Answers link the notes they use.</p>
            {/* Three quiet hints, as before: the selection actions when text is selected. */}
            {(notePath ? HINTS[selection.trim() ? 'selection' : 'note'] : [])
              .map((id) => AI_ACTIONS.find((a) => a.id === id)!)
              .map((a) => (
                <button key={a.id} className="hint" onClick={() => void send(a.prompt)}>
                  {a.name.replace(/^AI: /, '')}
                </button>
              ))}
            <button className="hint" onClick={() => setInput('Draft a follow-up note with next steps')}>
              Draft a follow-up note with next steps
            </button>
          </div>
        ) : null}
        {msgs.map((m, i) => (m.role === 'user' ? <div key={i} className="msg msg-user">{m.content}</div> : <AssistantMessage key={i} m={m} notePath={notePath} />))}
      </div>
      <div className="assistant-context">
        <LabeledToggle label={notePath ? `This note` : 'No note open'} checked={useNote && !!notePath} disabled={!notePath} onChange={setUseNote} />
        <LabeledToggle label="Search the hive" checked={useHive} onChange={setUseHive} />
        {selection ? <span className="chip">Selection · {selection.length} chars</span> : null}
      </div>
      <div className="assistant-input">
        <textarea
          rows={3}
          placeholder="Ask anything about your notes"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {streaming ? (
          <Button variant="secondary" onClick={() => streamingId && void api().ai.cancel(streamingId)}>
            Stop
          </Button>
        ) : (
          <Button variant="primary" disabled={!input.trim()} onClick={() => void send()}>
            Send
          </Button>
        )}
      </div>
    </div>
  );
}
