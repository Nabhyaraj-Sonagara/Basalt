// Upkeep for flashcards: find and replace in cards, duplicates, missing or unused media, and
// cards whose front has gone blank. Node only (it reads and writes the hive through the store).
import { stripHtml } from './card-types';
import { splitFrontmatter } from './parse';
import type { CardRecord } from './cards';
import type { ReviewStore } from './review-store';

const MEDIA = /\.(png|jpe?g|gif|webp|svg|bmp|avif|mp3|wav|ogg|m4a|flac|opus|webm|mp4)$/i;
/** Where imported Anki media goes; files here that nothing uses are reported as unused. */
export const ANKI_MEDIA_FOLDER = 'Attachments/Anki';

// ---------- find and replace ----------

export interface FindReplaceRequest {
  /** Cards to change, as a card search; empty for every card. */
  query: string;
  find: string;
  replace: string;
  regex?: boolean;
  matchCase?: boolean;
  /** Count only; change nothing. */
  dryRun?: boolean;
}

export interface FindReplaceResult {
  /** Notes that changed (or would change). */
  notes: string[];
  replacements: number;
}

function pattern(r: FindReplaceRequest): RegExp {
  if (!r.find) throw new Error('Type something to find.');
  if (r.find.length > 1000) throw new Error('That search is too long.');
  const src = r.regex ? r.find : r.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(src, r.matchCase ? 'g' : 'gi');
  } catch (e) {
    throw new Error(`That isn’t a valid regular expression: ${(e as Error).message}`);
  }
}

/** The 0-based lines of a note that hold the cards' text. */
function regions(text: string, cards: CardRecord[], fieldNames: Set<string>): Set<number> {
  const lines = new Set<number>();
  const all = text.split('\n');
  for (const c of cards) {
    if (c.kind === 'occlusion') continue;
    if (c.template) {
      // Field values: matching properties, and the bodies of `## Field` sections.
      const fm = splitFrontmatter(text);
      const fmEnd = text.slice(0, fm.bodyStart).split('\n').length - 1;
      for (let i = 1; i < fmEnd; i++) {
        const m = /^([^:#\s][^:]*):\s*\S/.exec(all[i]);
        if (m && fieldNames.has(m[1].trim().toLowerCase())) lines.add(i);
      }
      let inField = false;
      let fence = false;
      for (let i = fmEnd; i < all.length; i++) {
        if (/^\s*(`{3,}|~{3,})/.test(all[i])) fence = !fence;
        const h = fence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(all[i]);
        if (h) {
          inField = h[1].length === 2 && fieldNames.has(h[2].trim().toLowerCase());
          continue;
        }
        if (inField) lines.add(i);
      }
      continue;
    }
    for (let i = c.line; i <= c.endLine; i++) lines.add(i);
  }
  return lines;
}

/**
 * Replaces text in the cards a search finds: on their lines for card lines, and in their field
 * values for card type notes. Block ids (`^c-…`) and field names are never touched.
 */
export async function findReplace(store: ReviewStore, r: FindReplaceRequest): Promise<FindReplaceResult> {
  const re = pattern(r);
  const cards = r.query.trim() ? store.search(r.query) : store.cards();
  const byNote = new Map<string, CardRecord[]>();
  for (const c of cards) byNote.set(c.notePath, [...(byNote.get(c.notePath) ?? []), c]);
  const result: FindReplaceResult = { notes: [], replacements: 0 };
  for (const [path, list] of byNote) {
    const text = store.hive.text(path) ?? (await store.hive.read(path));
    const names = new Set<string>();
    for (const c of list) if (c.template) for (const f of store.cardType(c.template.type)?.fields ?? Object.keys(c.template.fields)) names.add(f.toLowerCase());
    const lines = text.split('\n');
    let count = 0;
    for (const i of [...regions(text, list, names)].sort((a, b) => a - b)) {
      const line = lines[i];
      // Keep a trailing block id and a property's key out of reach.
      const id = /([ \t]\^[A-Za-z0-9-]+[ \t]*)$/.exec(line);
      const key = /^([^:#\s][^:]*:\s*)/.exec(line);
      const start = list.some((c) => c.template) && key && names.has(key[1].replace(/:\s*$/, '').trim().toLowerCase()) ? key[1].length : 0;
      const end = id ? line.length - id[1].length : line.length;
      const body = line.slice(start, end);
      let n = 0;
      const next = body.replace(re, (...args) => {
        n++;
        if (!r.regex) return r.replace;
        // `$1`, `$&` and `$$` as in JavaScript's replace.
        const groups = args.slice(1, -2) as (string | undefined)[];
        return r.replace.replace(/\$(\$|&|\d{1,2})/g, (_m, g: string) => (g === '$' ? '$' : g === '&' ? (args[0] as string) : (groups[Number(g) - 1] ?? '')));
      });
      if (!n) continue;
      count += n;
      lines[i] = line.slice(0, start) + next + line.slice(end);
    }
    if (!count) continue;
    result.notes.push(path);
    result.replacements += count;
    if (!r.dryRun) {
      await store.hive.write(path, lines.join('\n'));
      store.refresh(path);
    }
  }
  // Notes come in index order, which depends on how the disk lists files; sort for a stable answer.
  result.notes.sort();
  return result;
}

// ---------- duplicates ----------

export interface DuplicateGroup {
  /** The front they share, as plain text. */
  front: string;
  cards: { id: string; notePath: string; line: number; deck: string }[];
}

/** A front as duplicates are compared: plain text, one space, any case. */
export const plainFront = (s: string) =>
  stripHtml(s)
    .replace(/[*_`~=]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** The text a card's note is known by: its first field, its cloze line, or its question. */
export function cardFront(store: ReviewStore, c: CardRecord): string {
  if (c.template) {
    const first = store.cardType(c.template.type)?.fields[0];
    return (first ? c.template.fields[first] : Object.values(c.template.fields)[0]) ?? '';
  }
  if (c.kind === 'cloze') {
    const src = store.hive.text(c.notePath)?.split('\n')[c.line] ?? c.front;
    return src.replace(/[ \t]\^[A-Za-z0-9-]+[ \t]*$/, '').replace(/\{\{c\d+(?:,\d+)*::([\s\S]*?)(?:::[^}]*)?\}\}/g, '$1');
  }
  return c.kind === 'reverse' && /\/r$/.test(c.id) ? c.back : c.front;
}

/** Notes (one entry per card source) that share a front, among the cards a search finds. */
export function findDuplicates(store: ReviewStore, query = ''): DuplicateGroup[] {
  const cards = query.trim() ? store.search(query) : store.cards();
  const groups = new Map<string, DuplicateGroup>();
  const seen = new Set<string>();
  for (const c of cards) {
    if (c.kind === 'occlusion') continue;
    const source = `${c.notePath}\u0000${c.key}`;
    if (seen.has(source)) continue;
    seen.add(source);
    const front = cardFront(store, c);
    const k = plainFront(front);
    if (!k) continue;
    const g = groups.get(k) ?? { front: k.length > 120 ? `${stripHtml(front).trim().slice(0, 117)}…` : stripHtml(front).trim(), cards: [] };
    g.cards.push({ id: c.id, notePath: c.notePath, line: c.line, deck: c.deck });
    groups.set(k, g);
  }
  return [...groups.values()].filter((g) => g.cards.length > 1).sort((a, b) => b.cards.length - a.cards.length || a.front.localeCompare(b.front));
}

/** Cards in other notes of the deck with the same front, for a warning while writing one. */
export function duplicatesOf(store: ReviewStore, front: string, deck: string, exceptNote?: string): { notePath: string; line: number }[] {
  const k = plainFront(front);
  if (!k) return [];
  const out: { notePath: string; line: number }[] = [];
  const seen = new Set<string>();
  for (const c of store.cards()) {
    if (c.kind === 'occlusion' || c.deck !== deck) continue;
    if (c.notePath === exceptNote) continue;
    const source = `${c.notePath}\u0000${c.key}`;
    if (seen.has(source)) continue;
    seen.add(source);
    if (plainFront(cardFront(store, c)) === k) out.push({ notePath: c.notePath, line: c.line });
  }
  return out;
}

// ---------- media ----------

export interface MediaReport {
  /** Pictures and sounds cards use that aren't in the hive (0-based lines). */
  missing: { notePath: string; target: string; line: number }[];
  /** Files in the Anki media folder that no note uses. */
  unused: string[];
}

/** Checks the pictures and sounds cards use, and imported media nothing uses any more. */
export function checkMedia(store: ReviewStore): MediaReport {
  const hive = store.hive;
  const report: MediaReport = { missing: [], unused: [] };
  const cardNotes = new Set(store.cards().map((c) => c.notePath));
  for (const path of cardNotes) {
    for (const e of hive.notes.get(path)?.embeds ?? []) {
      if (MEDIA.test(e.target) && !hive.resolve(e.target, path)) report.missing.push({ notePath: path, target: e.target, line: e.line });
    }
  }
  for (const c of store.cards()) {
    if (c.occlusion && !hive.resolve(c.occlusion.data.image, c.notePath)) {
      if (!report.missing.some((m) => m.notePath === c.notePath && m.target === c.occlusion!.data.image)) report.missing.push({ notePath: c.notePath, target: c.occlusion.data.image, line: c.line });
    }
  }
  const used = new Set<string>();
  for (const n of hive.notes.values()) for (const o of hive.outgoing(n.path)) if (o.target) used.add(o.target);
  for (const c of store.cards()) {
    const img = c.occlusion && hive.resolve(c.occlusion.data.image, c.notePath);
    if (img) used.add(img);
  }
  const prefix = `${ANKI_MEDIA_FOLDER}/`;
  for (const f of hive.list()) {
    if (f.kind === 'file' && f.path.startsWith(prefix) && MEDIA.test(f.path) && !used.has(f.path)) report.unused.push(f.path);
  }
  report.missing.sort((a, b) => a.notePath.localeCompare(b.notePath) || a.line - b.line);
  report.unused.sort();
  return report;
}

// ---------- empty cards ----------

export interface EmptyCard {
  /** The card's id in the review history. */
  id: string;
  notePath: string;
  reviews: number;
}

/**
 * Cards with review history whose note is still here but no longer makes them: a card type
 * template whose front is now blank, or a cloze number that was taken out. They aren't studied;
 * their history stays in case the field is filled in again.
 */
export function emptyCards(store: ReviewStore): EmptyCard[] {
  const live = new Set(store.cards().map((c) => c.id));
  const byKey = new Map<string, string>();
  for (const c of store.cards()) byKey.set(c.key, c.notePath);
  const out: EmptyCard[] = [];
  for (const [id, s] of store.states) {
    if (live.has(id) || live.has(store.resolveId(id))) continue;
    const key = id.split('/')[0];
    const notePath = byKey.get(key);
    if (notePath) out.push({ id, notePath, reviews: s.fsrs.reps });
  }
  return out.sort((a, b) => a.notePath.localeCompare(b.notePath) || a.id.localeCompare(b.id));
}

// ---------- backups ----------

/** Folder (in the hive's `.basalt`) for monthly zips of the review history. */
export const REVIEW_BACKUP_DIR = 'review-backups';

/**
 * Zips `.basalt/review/` (history, presets, sessions) into `.basalt/review-backups/<yyyy-mm>.zip`
 * once a month, keeping the last `keep`. Zips aren't synced: they're this computer's safety net.
 * Resolves with the new file's path, or null when this month's backup already exists.
 */
export async function backupReviewData(store: ReviewStore, now = Date.now(), keep = 12): Promise<string | null> {
  const { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { zipSync } = await import('fflate');
  const root = store.hive.abs('.basalt/review');
  if (!existsSync(root)) return null;
  const dir = store.hive.abs(`.basalt/${REVIEW_BACKUP_DIR}`);
  const d = new Date(now);
  const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.zip`;
  if (existsSync(join(dir, name))) return null;
  const files: Record<string, Uint8Array> = {};
  const walk = (abs: string, rel: string) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const a = join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(a, r);
      else if (e.isFile() && statSync(a).size < 200_000_000) files[`review/${r}`] = new Uint8Array(readFileSync(a));
    }
  };
  walk(root, '');
  if (!Object.keys(files).length) return null;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), zipSync(files, { level: 6 }));
  const old = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}\.zip$/.test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return `.basalt/${REVIEW_BACKUP_DIR}/${name}`;
}
