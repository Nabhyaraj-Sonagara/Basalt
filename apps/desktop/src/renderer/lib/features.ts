// Built-in plugins: parts of Basalt that each hive can turn off, so the core stays small (like
// Obsidian's core plugins). Turning one off hides its commands, hotkeys, panels and settings
// page; nothing in the hive changes. Saved in the hive as .basalt/features.json, listing only
// what is off, so features added later start on.
import { useSyncExternalStore } from 'react';
import type { IconName } from '@basalt/ui';
import type { RightView } from './store';

export interface Feature {
  id: string;
  name: string;
  description: string;
  icon: IconName;
  /** Command ids this feature owns. A command in two features needs both on. */
  commands: string[];
  /** Right-sidebar panels it owns. */
  panels?: RightView[];
  /** Settings pages it owns. */
  settings?: string[];
}

export const FEATURES: Feature[] = [
  {
    id: 'assistant',
    name: 'AI assistant',
    description: 'Ask about a note or the whole hive, and summarise, improve, explain or continue text with the model you connect. Adds the Assistant panel (⌘J or Ctrl+J), /Ask AI and right-click actions on selected text.',
    icon: 'highlight',
    commands: ['assistant', 'ai-summarise', 'ai-improve', 'ai-explain', 'ai-continue', 'ai-links', 'illustrate', 'illustrate-note', 'cards-generate'],
    panels: ['assistant'],
  },
  {
    id: 'flashcards',
    name: 'Flashcards',
    description: 'Cards in notes (Q :: A and clozes), spaced-repetition study, statistics, and Anki import and export.',
    icon: 'task',
    commands: ['review', 'cards-browse', 'cards-stats', 'cards-info', 'cards-generate', 'cards-occlusion', 'cards-add', 'cards-import', 'cards-export'],
    panels: ['card'],
    settings: ['flashcards'],
  },
  { id: 'daily', name: 'Daily notes', description: "One note for each day, opened with a hotkey.", icon: 'daily', commands: ['daily', 'daily-prev', 'daily-next'] },
  { id: 'comb', name: 'Comb view', description: 'The graph of your notes and their links, for the hive and for the open note.', icon: 'comb', commands: ['comb'], panels: ['comb'] },
  { id: 'canvas', name: 'Canvas', description: 'Boards of cards, notes and links (.canvas files).', icon: 'comb', commands: ['new-canvas'] },
  { id: 'mindmap', name: 'Mind maps', description: 'Show a note as a mind map, and make new maps.', icon: 'wikilink', commands: ['new-mindmap', 'mindmap-from-note', 'mindmap-toggle'] },
  { id: 'pages', name: 'HTML pages', description: 'Make and show HTML pages in the hive, in a sandbox.', icon: 'external', commands: ['new-page'] },
  { id: 'tables', name: 'Note tables', description: 'A table of notes and their properties.', icon: 'task', commands: ['table'] },
  { id: 'related', name: 'Related notes', description: 'The Related panel: notes close in meaning to the open note, from semantic search.', icon: 'search', commands: ['related'], panels: ['related'] },
  { id: 'mcp', name: 'Connect with MCP', description: 'Let Claude Desktop, Claude Code or Codex work on this hive.', icon: 'command', commands: ['agents'], settings: ['mcp'] },
  { id: 'sync', name: 'Sync', description: 'End-to-end encrypted sync between your devices.', icon: 'backlinks', commands: [], settings: ['sync'] },
];

export const FEATURES_FILE = 'features.json';
export type FeaturesFile = { off?: string[] };

let off = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function featureOn(id: string): boolean {
  return !off.has(id);
}

/** Replaces the list of features that are off (after a hive opens). */
export function setFeaturesOff(ids: string[]): void {
  off = new Set(ids.filter((id) => FEATURES.some((f) => f.id === id)));
  emit();
}

export function featuresOff(): string[] {
  return [...off];
}

const ownersOf = (key: 'commands' | 'panels' | 'settings', id: string) => FEATURES.filter((f) => (f[key] as string[] | undefined)?.includes(id));

/** False when the command belongs to a feature that is off. */
export function commandAllowed(id: string): boolean {
  return ownersOf('commands', id).every((f) => featureOn(f.id));
}
export function panelAllowed(id: string): boolean {
  return ownersOf('panels', id).every((f) => featureOn(f.id));
}
export function settingsAllowed(id: string): boolean {
  return ownersOf('settings', id).every((f) => featureOn(f.id));
}

/** Re-renders when a feature turns on or off; returns featureOn for convenience. */
export function useFeatures(): (id: string) => boolean {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => off,
  );
  return featureOn;
}

export function onFeaturesChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Reads .basalt/features.json for the open hive. */
export async function loadFeatures(): Promise<void> {
  try {
    const cfg = await window.basalt.hive.readConfig<FeaturesFile>(FEATURES_FILE);
    setFeaturesOff(Array.isArray(cfg?.off) ? cfg.off.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    setFeaturesOff([]);
  }
}

/** Turns a built-in feature on or off for this hive and saves it. */
export async function setFeatureOn(id: string, on: boolean): Promise<void> {
  const next = new Set(off);
  if (on) next.delete(id);
  else next.add(id);
  setFeaturesOff([...next]);
  await window.basalt.hive.writeConfig(FEATURES_FILE, { off: [...next].sort() } satisfies FeaturesFile);
}
