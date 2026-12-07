// Where Basalt keeps secrets (AI provider keys, the sync session): encrypted with the OS keychain
// through Electron's safeStorage, in files under userData, never in the hive.
//
// On Linux without a keyring (no Secret Service or KWallet), Electron "encrypts" with a fixed,
// publicly known password (the `basic_text` backend). That is not protection, so Basalt treats it
// like having no keychain: secrets stay in memory for the session and are never written to disk.
import { promises as fs } from 'node:fs';

/** Pure check, so it can be tested without Electron. */
export function isSecureBackend(platform: NodeJS.Platform, encryptionAvailable: boolean, backend?: string): boolean {
  if (!encryptionAvailable) return false;
  if (platform !== 'linux') return true;
  return !!backend && backend !== 'basic_text' && backend !== 'unknown';
}

/** Whether safeStorage really protects secrets on this computer. */
export function keychainAvailable(safeStorage: { isEncryptionAvailable(): boolean; getSelectedStorageBackend?(): string }): boolean {
  let backend: string | undefined;
  try {
    backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend?.() : undefined;
  } catch {
    backend = undefined;
  }
  return isSecureBackend(process.platform, safeStorage.isEncryptionAvailable(), backend);
}

/** Shown when there's no keychain, so people know why keys don't survive a restart. */
export const NO_KEYCHAIN_HINT =
  process.platform === 'linux'
    ? 'No system keyring was found, so keys are kept only until you quit Basalt. Install and unlock GNOME Keyring or KWallet to save them.'
    : 'Keys you enter are kept only until you quit Basalt.';

/**
 * Whether two endpoints are the same server (scheme, host and port). A saved key is only ever
 * sent to the server it was entered for: change the endpoint and the key has to be entered again.
 */
export function sameEndpoint(a?: string, b?: string): boolean {
  const origin = (u?: string) => {
    if (!u) return '';
    try {
      return new URL(u.trim()).origin.toLowerCase();
    } catch {
      return u.trim().toLowerCase();
    }
  };
  return origin(a) === origin(b);
}

/** Writes a file only this user can read (mode 600 applies only when a file is created, so chmod too). */
export async function writePrivateFile(path: string, data: string): Promise<void> {
  await fs.writeFile(path, data, { mode: 0o600 });
  await fs.chmod(path, 0o600).catch(() => {});
}
