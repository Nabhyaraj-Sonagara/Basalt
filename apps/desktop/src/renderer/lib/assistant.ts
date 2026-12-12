// Ways to use the AI assistant on the open note: the Ask AI button, quick actions (summarise,
// improve, explain, continue, suggest links) and right-click actions on selected text. Each one
// opens the Assistant panel; quick actions also send their request at once.
import { editorFor } from '../components/Editor';
import { activeTab, getState, setState } from './store';

/** The text a request was about, so an answer can replace it later. */
export interface AskTarget {
  tabId: string;
  path: string;
  from: number;
  to: number;
  text: string;
}

export interface Ask {
  prompt: string;
  send: boolean;
}

export interface AiAction {
  id: string;
  name: string;
  /** The request sent to the model; the note and the selection go with it. */
  prompt: string;
  needs: 'note' | 'selection';
}

/** Answers that are text to put in the note come back in a ```markdown block, which gets Insert and Replace buttons. */
const AS_BLOCK = 'Reply with only the new text, in one ```markdown block.';

export const AI_ACTIONS: AiAction[] = [
  { id: 'ai-summarise', name: 'AI: Summarise this note', prompt: 'Summarise this note in five short bullet points.', needs: 'note' },
  { id: 'ai-improve', name: 'AI: Improve the selected text', prompt: `Rewrite the selected text so that it is clearer and shorter. Keep its meaning, its voice and its Markdown. ${AS_BLOCK}`, needs: 'selection' },
  { id: 'ai-explain', name: 'AI: Explain the selected text', prompt: 'Explain the selected text in simple words, in a short paragraph.', needs: 'selection' },
  { id: 'ai-continue', name: 'AI: Continue writing this note', prompt: `Continue this note from where it ends, in the same style, for one or two paragraphs. ${AS_BLOCK}`, needs: 'note' },
  { id: 'ai-links', name: 'AI: Suggest links for this note', prompt: 'Which notes in my hive should this note link to? List them as [[wikilinks]], each with one line on why.', needs: 'note' },
];

let pending: Ask | null = null;
const subs = new Set<() => void>();

/** The request waiting for the Assistant panel, if any (taken once). */
export function takeAsk(): Ask | null {
  const a = pending;
  pending = null;
  return a;
}

export function onAsk(fn: () => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}

/** The selection in the open note's editor (empty when nothing is selected), for Replace selection. */
export function currentTarget(notePath: string | null): AskTarget | undefined {
  if (!notePath) return undefined;
  const s = getState();
  const tabs = s.panes.flatMap((p) => p.tabs.filter((t) => t.id === p.active));
  const tab = tabs.find((t) => t.kind === 'note' && t.path === notePath && activeTab()?.id === t.id) ?? tabs.find((t) => t.kind === 'note' && t.path === notePath);
  const view = tab ? editorFor(tab.id) : undefined;
  if (!tab || !view) return undefined;
  const { from, to } = view.state.selection.main;
  return { tabId: tab.id, path: notePath, from, to, text: view.state.sliceDoc(from, to) };
}

/** Opens the Assistant panel; with `send`, also sends the request at once. */
export function askAssistant(prompt = '', opts: { send?: boolean } = {}): void {
  pending = { prompt, send: !!opts.send && !!prompt.trim() };
  setState({ rightOpen: true, rightView: 'assistant' });
  subs.forEach((f) => f());
  setTimeout(() => document.querySelector<HTMLTextAreaElement>('.assistant-input textarea')?.focus(), 40);
}

/** Puts an answer in the place the request was about: over the selection, or at the cursor. */
export function putAnswer(text: string, target: AskTarget | undefined, mode: 'replace' | 'insert'): 'done' | 'moved' | 'no-editor' {
  const view = target ? editorFor(target.tabId) : undefined;
  if (!target || !view) return 'no-editor';
  const doc = view.state.doc;
  if (mode === 'replace' && target.text) {
    let { from, to } = target;
    if (view.state.sliceDoc(from, to) !== target.text) {
      // The note changed since the request: find the same text again.
      const at = doc.toString().indexOf(target.text);
      if (at < 0) return 'moved';
      from = at;
      to = at + target.text.length;
    }
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from, head: from + text.length } });
  } else {
    const pos = view.state.selection.main.head;
    view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length } });
  }
  view.focus();
  return 'done';
}
