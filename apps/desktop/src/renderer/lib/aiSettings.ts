import { useSyncExternalStore } from 'react';
import type { AiSettings } from '../../shared/api';

/**
 * One copy of the AI settings for the whole window. Settings → AI agent and the
 * assistant panel both read it, so a model picked in Settings shows up in the
 * open assistant panel straight away instead of after a restart.
 */
let current: AiSettings | null = null;
const subs = new Set<() => void>();

export const getAiSettings = () => current;

export function setAiSettings(s: AiSettings): void {
  current = s;
  subs.forEach((f) => f());
}

export function subscribeAiSettings(f: () => void): () => void {
  subs.add(f);
  return () => void subs.delete(f);
}

export const useAiSettings = () => useSyncExternalStore(subscribeAiSettings, getAiSettings);

/** Providers that can answer in the assistant: a model, plus a key, a Claude Console sign-in or a local server. */
export const usableProviders = (ai: AiSettings) => ai.providers.filter((p) => p.model && (p.hasKey || p.signedIn || p.kind === 'openai-compatible'));
