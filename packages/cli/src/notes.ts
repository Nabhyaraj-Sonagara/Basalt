import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { ReviewStore, type CardRow, type Hive } from '@basalt/core';
import { createEmbedder, providersFromEnv, SemanticIndex, type ProviderConfig } from '@basalt/ai';

/** Accepts a path (`Projects/Plan.md`) or link text (`Plan`, `Projects/Plan`) and returns the hive path. */
export function resolveNote(hive: Hive, ref: string): string {
  const clean = ref.replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0].trim();
  if (hive.exists(clean)) return clean;
  const r = hive.resolve(clean);
  if (r) return r;
  throw new Error(`No note matches "${ref}". Try \`basalt list\` or a search.`);
}

/** Where a new note should go: keeps folders, adds `.md`. */
export function newNotePath(ref: string): string {
  const clean = ref.replace(/^\[\[|\]\]$/g, '').trim();
  return /\.[a-z0-9]+$/i.test(clean) ? clean : `${clean}.md`;
}

/** The embedding provider for semantic search: BASALT_EMBEDDINGS=<provider id>, else the built-in offline embedder. */
export function embeddingProvider(env = process.env): ProviderConfig | null {
  const want = env.BASALT_EMBEDDINGS;
  if (!want || want === 'builtin') return null;
  return providersFromEnv(env).find((p) => p.id === want && p.embeddingModel) ?? null;
}

export async function semanticIndex(hive: Hive): Promise<SemanticIndex> {
  const idx = new SemanticIndex(hive, createEmbedder(embeddingProvider()));
  await idx.update();
  return idx;
}

/** Where this computer's CLI device id lives: `$XDG_CONFIG_HOME/basalt/device-id` (or the OS equivalent). */
export function deviceIdPath(env = process.env): string {
  const base = env.XDG_CONFIG_HOME || (process.platform === 'win32' && env.APPDATA) || join(homedir(), '.config');
  return join(base, 'basalt', 'device-id');
}

/** A random id for this computer's review log, made once. Only `basalt review` needs it. */
export function cliDeviceId(env = process.env): string {
  const file = deviceIdPath(env);
  try {
    const id = readFileSync(file, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{4,64}$/.test(id)) return id;
  } catch {
    // made below
  }
  const id = `cli-${randomBytes(6).toString('hex')}`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${id}\n`, { mode: 0o600 });
  return id;
}

/** Cards and review history for a hive. `device` names this computer's log; readers can use any name. */
export async function openReview(hive: Hive, device = 'reader'): Promise<ReviewStore> {
  const store = new ReviewStore(hive, device);
  await store.load();
  return store;
}

/** Card Markdown as plain text: cloze spans and other HTML tags dropped, text kept. */
export function plainCard(md: string): string {
  return md.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
}

/** A card row trimmed for people and agents: dates as ISO strings, no internal fields. */
export function cardSummary(r: CardRow): Record<string, unknown> {
  return {
    id: r.id,
    note: r.notePath,
    line: r.line + 1,
    deck: r.deck,
    kind: r.kind,
    front: plainCard(r.front),
    back: plainCard(r.back),
    state: r.state,
    due: r.due == null ? null : new Date(r.due).toISOString(),
    intervalDays: r.interval,
    reps: r.reps,
    lapses: r.lapses,
    ...(r.flag ? { flag: r.flag } : {}),
    ...(r.suspended ? { suspended: true } : {}),
    ...(r.buried ? { buried: true } : {}),
    ...(r.leech ? { leech: true } : {}),
  };
}
