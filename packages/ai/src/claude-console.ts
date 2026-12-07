// Claude Console sign-in made with Anthropic's `ant` CLI (`ant auth login`).
//
// The official SDK uses that sign-in on its own when no API key is given, so Basalt never reads,
// copies or stores the token: this only checks whether a sign-in is there, to show it in Settings
// and to offer Claude without a key. Usage is billed to the user's Claude Console (API) account;
// this is not a claude.ai subscription login, which third-party apps may not offer.
import { promises as fs } from 'node:fs';
import { basename } from 'node:path';
import { getCredentialsPath, loadConfigWithSource } from '@anthropic-ai/sdk/core/credentials';

export interface ClaudeConsoleSignIn {
  signedIn: boolean;
  /** The `ant` profile in use, for example "default". */
  profile: string | null;
  /** The Console workspace the sign-in is scoped to, when the profile records one. */
  workspaceId: string | null;
}

/** The command people run once to sign in. */
export const CLAUDE_CONSOLE_LOGIN = 'ant auth login';
export const CLAUDE_CONSOLE_DOCS = 'https://platform.claude.com/docs/en/manage-claude/authentication#sign-in-with-the-cli';

/**
 * Whether the Anthropic SDK will find a sign-in for the active `ant` profile (honours
 * ANTHROPIC_CONFIG_DIR and ANTHROPIC_PROFILE). Mirrors the SDK: the profile's config file must
 * exist, and a `user_oauth` profile (what `ant auth login` writes) also needs its credentials file.
 */
export async function claudeConsoleSignIn(): Promise<ClaudeConsoleSignIn> {
  let profile: string | null = null;
  try {
    const loaded = await loadConfigWithSource();
    const file = await getCredentialsPath(loaded?.config ?? null);
    if (file) profile = basename(file).replace(/\.json$/, '');
    if (!loaded) return { signedIn: false, profile, workspaceId: null };
    const { config } = loaded;
    let signedIn = config.authentication.type !== 'user_oauth';
    if (!signedIn && file) {
      const st = await fs.stat(file).catch(() => null);
      signedIn = !!st?.isFile() && st.size > 0;
    }
    return { signedIn, profile, workspaceId: config.workspace_id ?? null };
  } catch {
    // A broken profile, or one named in ANTHROPIC_PROFILE that doesn't exist.
    return { signedIn: false, profile, workspaceId: null };
  }
}
