import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeConsoleSignIn, createProvider, providersFromEnv } from '../src';

// Every test points the SDK at a throwaway config dir, never the real ~/.config/anthropic.
const saved: Record<string, string | undefined> = {};
const VARS = ['ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_PROFILE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
let dir: string;

beforeEach(() => {
  for (const v of VARS) {
    saved[v] = process.env[v];
    delete process.env[v];
  }
  dir = mkdtempSync(join(tmpdir(), 'basalt-anthropic-'));
  process.env.ANTHROPIC_CONFIG_DIR = dir;
});

afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
  rmSync(dir, { recursive: true, force: true });
});

// Shaped like what `ant auth login` leaves behind: a user_oauth profile plus its credentials file.
function signIn(profile = 'default', workspace?: string, { credentials = true } = {}) {
  mkdirSync(join(dir, 'configs'), { recursive: true });
  writeFileSync(join(dir, 'configs', `${profile}.json`), JSON.stringify({ workspace_id: workspace, authentication: { type: 'user_oauth' } }));
  if (!credentials) return;
  mkdirSync(join(dir, 'credentials'), { recursive: true });
  writeFileSync(join(dir, 'credentials', `${profile}.json`), JSON.stringify({ type: 'oauth_token', access_token: 'not-a-real-token' }));
}

describe('Claude Console sign-in', () => {
  it('reports signed out with no credentials', async () => {
    expect(await claudeConsoleSignIn()).toEqual({ signedIn: false, profile: 'default', workspaceId: null });
  });

  it('needs the credentials file, as the SDK does', async () => {
    signIn('default', undefined, { credentials: false });
    expect((await claudeConsoleSignIn()).signedIn).toBe(false);
  });

  it('ignores a token file with no profile config, which the SDK would not use', async () => {
    mkdirSync(join(dir, 'credentials'), { recursive: true });
    writeFileSync(join(dir, 'credentials', 'default.json'), '{}');
    expect((await claudeConsoleSignIn()).signedIn).toBe(false);
  });

  it('reports signed out when ANTHROPIC_PROFILE names a missing profile', async () => {
    process.env.ANTHROPIC_PROFILE = 'gone';
    expect((await claudeConsoleSignIn()).signedIn).toBe(false);
  });

  it('finds the default profile', async () => {
    signIn();
    expect(await claudeConsoleSignIn()).toMatchObject({ signedIn: true, profile: 'default' });
  });

  it('follows ANTHROPIC_PROFILE and reads the workspace', async () => {
    signIn('work', 'wrkspc_123');
    process.env.ANTHROPIC_PROFILE = 'work';
    expect(await claudeConsoleSignIn()).toEqual({ signedIn: true, profile: 'work', workspaceId: 'wrkspc_123' });
  });

  it('lets the claude provider run without a key when signed in', () => {
    expect(providersFromEnv({}).map((p) => p.id)).not.toContain('claude');
    expect(providersFromEnv({}, { claudeConsole: true }).map((p) => p.id)).toContain('claude');
    // Other key-based providers still need their key.
    expect(providersFromEnv({}, { claudeConsole: true }).map((p) => p.id)).not.toContain('openai');
  });

  it('explains how to sign in when there is no key and no sign-in', async () => {
    const p = createProvider({ id: 'claude', kind: 'anthropic', label: 'Claude', model: 'claude-opus-5-5' });
    await expect(p.listModels()).rejects.toThrow(/needs an API key or a Claude Console sign-in/);
  });
});
