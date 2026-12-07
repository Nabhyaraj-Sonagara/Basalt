import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isSecureBackend, sameEndpoint, writePrivateFile } from '../src/main/secrets';

describe('secret storage', () => {
  it("doesn't trust Linux's fixed-password fallback", () => {
    expect(isSecureBackend('darwin', true)).toBe(true);
    expect(isSecureBackend('win32', true)).toBe(true);
    expect(isSecureBackend('linux', true, 'gnome_libsecret')).toBe(true);
    expect(isSecureBackend('linux', true, 'kwallet5')).toBe(true);
    expect(isSecureBackend('linux', true, 'basic_text')).toBe(false);
    expect(isSecureBackend('linux', true, undefined)).toBe(false);
    expect(isSecureBackend('darwin', false)).toBe(false);
  });

  it('treats a different scheme, host or port as a different server', () => {
    expect(sameEndpoint('https://api.openai.com/v1', 'https://api.openai.com/v1/')).toBe(true);
    expect(sameEndpoint('http://localhost:1234', 'http://localhost:1234/v1')).toBe(true);
    expect(sameEndpoint(undefined, undefined)).toBe(true);
    expect(sameEndpoint('https://api.openai.com/v1', 'https://evil.example/v1')).toBe(false);
    expect(sameEndpoint('https://api.openai.com/v1', 'http://api.openai.com/v1')).toBe(false);
    expect(sameEndpoint('http://127.0.0.1:1234/v1', 'http://127.0.0.1:9999/v1')).toBe(false);
    expect(sameEndpoint(undefined, 'https://evil.example/v1')).toBe(false);
  });

  const dir = mkdtempSync(join(tmpdir(), 'basalt-secrets-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it.skipIf(process.platform === 'win32')('keeps the settings file private even if it already existed', async () => {
    const f = join(dir, 'ai.json');
    writeFileSync(f, '{}');
    chmodSync(f, 0o644);
    await writePrivateFile(f, '{"keys":{}}');
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });
});
