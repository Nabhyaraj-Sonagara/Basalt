import { describe, expect, it } from 'vitest';
import type { AiSettings, ProviderSettings } from '../src/shared/api';
import { getAiSettings, setAiSettings, subscribeAiSettings, usableProviders } from '../src/renderer/lib/aiSettings';

const provider = (p: Partial<ProviderSettings>): ProviderSettings =>
  ({ id: 'claude', kind: 'anthropic', label: 'Claude', model: 'claude-sonnet-5-5', hasKey: false, ...p }) as ProviderSettings;
const settings = (providers: ProviderSettings[], chatProvider: string | null = null): AiSettings =>
  ({ providers, chatProvider, embeddings: 'builtin', keychain: true, keychainNote: null, claudeConsole: {} }) as unknown as AiSettings;

describe('shared AI settings', () => {
  it('tells an open assistant panel when a model is connected in Settings', () => {
    setAiSettings(settings([]));
    let seen = getAiSettings();
    const off = subscribeAiSettings(() => (seen = getAiSettings()));
    expect(usableProviders(seen!)).toHaveLength(0);

    // Settings → AI agent saves a provider with a key.
    setAiSettings(settings([provider({ hasKey: true })], 'claude'));
    expect(usableProviders(seen!).map((p) => p.id)).toEqual(['claude']);
    off();
  });

  it('only counts providers that have a model and a way to sign in', () => {
    const ai = settings([
      provider({ id: 'a', hasKey: true }),
      provider({ id: 'b', hasKey: false }),
      provider({ id: 'c', signedIn: true }),
      provider({ id: 'd', kind: 'openai-compatible' }),
      provider({ id: 'e', hasKey: true, model: '' }),
    ]);
    expect(usableProviders(ai).map((p) => p.id)).toEqual(['a', 'c', 'd']);
  });
});
