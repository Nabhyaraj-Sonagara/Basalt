// Anki packages (.apkg, .colpkg) and Anki-style CSV, in and out. Node only.
//
// Written from public descriptions of the file format (genanki's schema, MIT licensed, and the
// AnkiDroid wiki), not from Anki's code. Only the "legacy" package layout is read and written:
// a zip with `collection.anki2` or `collection.anki21` (SQLite, schema 11), a `media` JSON file
// mapping "0", "1", … to file names, and the media files under those numbers. Anki writes this
// layout when “Support older Anki versions” is ticked in its export dialog.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { builtinCardType, serializeCardType, stripHtml, type CardType } from './card-types';
import { hashText, normalizeDeck, parseCards, type CardRecord } from './cards';
import type { Hive } from './hive';
import { renderMarkdown } from './markdown';
import { extOf } from './resolve';
import { readMnemosyne } from './mnemosyne';
import { REVIEW_LOG_DIR, type ReviewStore } from './review-store';
import type { ReviewEvent, ReviewRating } from './review';

// ---------- the collection, as read ----------

export interface AnkiModel {
  id: string;
  name: string;
  /** 0 standard, 1 cloze. */
  type: 0 | 1;
  fields: string[];
  templates: { name: string; qfmt: string; afmt: string }[];
  css: string;
  sortf: number;
}

export interface AnkiNote {
  id: number;
  guid: string;
  mid: string;
  tags: string[];
  fields: string[];
  /** CSV rows carry their deck on the note; package notes take it from their cards. */
  deck?: string;
}

export interface AnkiCard {
  id: number;
  nid: number;
  did: string;
  ord: number;
  type: number;
  queue: number;
  due: number;
  ivl: number;
  reps: number;
  lapses: number;
  flags: number;
  /** Other apps' imports carry a due time and last review instead of a review log (epoch ms). */
  dueAt?: number;
  lastAt?: number;
}

export interface AnkiRevlog {
  id: number;
  cid: number;
  ease: number;
  ivl: number;
  type: number;
  time: number;
}

export interface AnkiCollection {
  /** Collection creation time, epoch seconds. */
  crt: number;
  schedVer: number;
  models: Map<string, AnkiModel>;
  /** Deck id → name (`A::B`). */
  decks: Map<string, string>;
  notes: AnkiNote[];
  cards: AnkiCard[];
  revlog: AnkiRevlog[];
  media: Map<string, Uint8Array>;
}

export class AnkiFormatError extends Error {}

const NEWER_FORMAT =
  'This file uses the newer Anki package format, which Basalt can’t read yet. In Anki, export the deck again with “Support older Anki versions” ticked, then import that file.';

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);

/** Reads a .apkg or .colpkg file. */
export async function readAnkiPackage(data: Uint8Array): Promise<AnkiCollection> {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data);
  } catch {
    throw new AnkiFormatError('This isn’t an Anki package: it couldn’t be opened as a zip file.');
  }
  const db = files['collection.anki21'] ?? (files['collection.anki21b'] ? undefined : files['collection.anki2']);
  if (!db) throw new AnkiFormatError(files['collection.anki21b'] ? NEWER_FORMAT : 'This isn’t an Anki package: there is no collection inside.');

  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'basalt-anki-'));
  const file = join(dir, 'collection.anki2');
  writeFileSync(file, db);
  const sql = new DatabaseSync(file);
  try {
    const col = sql.prepare('SELECT crt, models, decks, conf FROM col LIMIT 1').get() as Row | undefined;
    if (!col) throw new AnkiFormatError('This Anki package has an empty collection.');
    const rawModels = JSON.parse(String(col.models || '{}')) as Record<string, Row>;
    const rawDecks = JSON.parse(String(col.decks || '{}')) as Record<string, Row>;
    const conf = JSON.parse(String(col.conf || '{}')) as Row;
    const models = new Map<string, AnkiModel>();
    for (const [id, m] of Object.entries(rawModels)) {
      const flds = (Array.isArray(m.flds) ? m.flds : []) as Row[];
      const tmpls = (Array.isArray(m.tmpls) ? m.tmpls : []) as Row[];
      models.set(String(m.id ?? id), {
        id: String(m.id ?? id),
        name: String(m.name ?? 'Note type'),
        type: num(m.type) === 1 ? 1 : 0,
        fields: [...flds].sort((a, b) => num(a.ord) - num(b.ord)).map((f) => String(f.name ?? '')),
        templates: [...tmpls].sort((a, b) => num(a.ord) - num(b.ord)).map((t) => ({ name: String(t.name ?? 'Card'), qfmt: String(t.qfmt ?? ''), afmt: String(t.afmt ?? '') })),
        css: String(m.css ?? ''),
        sortf: num(m.sortf),
      });
    }
    const decks = new Map<string, string>(Object.entries(rawDecks).map(([id, d]) => [String(d.id ?? id), String(d.name ?? 'Default')]));
    const notes = (sql.prepare('SELECT id, guid, mid, tags, flds FROM notes').all() as Row[]).map((n) => ({
      id: num(n.id),
      guid: String(n.guid ?? ''),
      mid: String(n.mid),
      tags: String(n.tags ?? '').split(/\s+/).filter(Boolean),
      fields: String(n.flds ?? '').split('\x1f'),
    }));
    const cards = (sql.prepare('SELECT id, nid, did, ord, type, queue, due, ivl, reps, lapses, flags FROM cards').all() as Row[]).map((c) => ({
      id: num(c.id),
      nid: num(c.nid),
      did: String(c.did),
      ord: num(c.ord),
      type: num(c.type),
      queue: num(c.queue),
      due: num(c.due),
      ivl: num(c.ivl),
      reps: num(c.reps),
      lapses: num(c.lapses),
      flags: num(c.flags),
    }));
    const revlog = (sql.prepare('SELECT id, cid, ease, ivl, type, time FROM revlog ORDER BY id').all() as Row[]).map((r) => ({
      id: num(r.id),
      cid: num(r.cid),
      ease: num(r.ease),
      ivl: num(r.ivl),
      type: num(r.type),
      time: num(r.time),
    }));
    const media = new Map<string, Uint8Array>();
    if (files.media) {
      let map: Record<string, string> = {};
      try {
        map = JSON.parse(strFromU8(files.media)) as Record<string, string>;
      } catch {
        /* the newer media list; the files can't be named, so they're left out */
      }
      for (const [k, name] of Object.entries(map)) if (files[k] && typeof name === 'string' && !name.includes('/') && !name.includes('\\')) media.set(name, files[k]);
    }
    return { crt: num(col.crt), schedVer: num(conf.schedVer) || 1, models, decks, notes, cards, revlog, media };
  } finally {
    sql.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- CSV ----------

/** Splits delimited text into rows, with "quoted" fields that may hold the separator, quotes ("") and new lines. */
export function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (ch === '"') {
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
      i++;
      continue;
    }
    if (text.startsWith(sep, i)) {
      row.push(field);
      field = '';
      i += sep.length;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch;
    i++;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim()));
}

const SEPARATORS: Record<string, string> = { comma: ',', semicolon: ';', tab: '\t', space: ' ', pipe: '|', colon: ':' };

/**
 * Reads Anki-style CSV: optional `#key:value` header lines (separator, html, tags, deck,
 * notetype, columns, and the `… column` keys), then one note per row. Without a header the
 * separator is guessed and every row is a Basic note (front, back).
 */
export function readAnkiCsv(text: string, opts: { deck?: string; types?: (name: string) => CardType | undefined; now?: number } = {}): AnkiCollection {
  // Rows get ids from the clock, like notes made in Anki, so two imports never share them.
  const base = opts.now ?? Date.now();
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const head: Record<string, string> = {};
  let start = 0;
  while (start < lines.length && lines[start].startsWith('#')) {
    const m = /^#([^:]+):(.*)$/.exec(lines[start]);
    if (m) head[m[1].trim().toLowerCase()] = m[2].trim();
    start++;
  }
  const body = lines.slice(start).join('\n');
  const sepName = head.separator?.toLowerCase();
  const sep = sepName ? (SEPARATORS[sepName] ?? head.separator!) : body.split('\n', 1)[0].includes('\t') ? '\t' : (body.match(/;/g)?.length ?? 0) > (body.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows = parseDelimited(body, sep);
  const col = (k: string) => (head[`${k} column`] ? Number(head[`${k} column`]) - 1 : -1);
  const tagsCol = col('tags');
  const deckCol = col('deck');
  const typeCol = col('notetype');
  const guidCol = col('guid');
  const special = new Set([tagsCol, deckCol, typeCol, guidCol].filter((n) => n >= 0));
  const named = head.columns ? parseDelimited(head.columns, sep)[0] ?? [] : [];
  const models = new Map<string, AnkiModel>();
  const modelFor = (name: string, width: number): AnkiModel => {
    const key = `${name}\u0000${width}`;
    const have = models.get(key);
    if (have) return have;
    const type = opts.types?.(name) ?? builtinCardType(name || 'Basic');
    const fields = type ? type.fields : Array.from({ length: Math.max(2, width) }, (_, i) => named.filter((_, j) => !special.has(j))[i] || `Field ${i + 1}`);
    const m: AnkiModel = type
      ? { id: `csv-${models.size}`, name: type.name, type: type.cloze ? 1 : 0, fields, templates: type.templates.map((t) => ({ name: t.name, qfmt: t.front, afmt: t.back })), css: type.css, sortf: 0 }
      : { id: `csv-${models.size}`, name: name || 'Imported', type: 0, fields, templates: [{ name: 'Card 1', qfmt: `{{${fields[0]}}}`, afmt: `{{FrontSide}}\n\n<hr id="answer">\n\n${fields.slice(1).map((f) => `{{${f}}}`).join('<br>\n')}` }], css: '', sortf: 0 };
    models.set(key, m);
    return m;
  };
  const allTags = (head.tags ?? '').split(/\s+/).filter(Boolean);
  const notes: AnkiNote[] = rows.map((r, i) => {
    const values = r.filter((_, j) => !special.has(j));
    const model = modelFor(typeCol >= 0 ? (r[typeCol] ?? '').trim() : (head.notetype ?? ''), values.length);
    const fields = model.fields.map((_, j) => values[j] ?? '');
    // Extra columns go on the last field rather than being lost.
    if (values.length > fields.length) fields[fields.length - 1] = [fields[fields.length - 1], ...values.slice(fields.length)].filter(Boolean).join('<br>');
    const deck = deckCol >= 0 && r[deckCol]?.trim() ? r[deckCol].trim() : (head.deck ?? opts.deck);
    return {
      id: base + i,
      guid: guidCol >= 0 ? (r[guidCol] ?? '') : '',
      mid: model.id,
      tags: [...allTags, ...(tagsCol >= 0 ? (r[tagsCol] ?? '').split(/\s+/).filter(Boolean) : [])],
      fields,
      deck,
    };
  });
  return { crt: 0, schedVer: 2, models: new Map([...models.values()].map((m) => [m.id, m])), decks: new Map(), notes, cards: [], revlog: [], media: new Map() };
}

// ---------- planning an import ----------

export interface ImportOptions {
  /** Folder for imported notes. */
  folder?: string;
  /** Folder for pictures and sounds. */
  mediaFolder?: string;
  /** `lines`: simple untagged cards go as lines in one note per deck; `notes`: one note per Anki note. */
  layout?: 'lines' | 'notes';
  /** Bring review history, suspensions, flags and the order of new cards. */
  scheduling?: boolean;
  /** `skip` leaves out notes whose first field matches a card already in the same deck. */
  duplicates?: 'skip' | 'keep';
  /** Card keys already in the hive (a note imported before has its key). */
  existingKeys?: Set<string>;
  /** `deck\0first field` of cards already in the hive. */
  existingFronts?: Set<string>;
  /** Card types already in the hive, by lower-case name. */
  existingTypes?: Map<string, CardType>;
  /** Deck for notes that have none (CSV). */
  deck?: string;
  now?: number;
}

export interface ImportSummary {
  notes: number;
  cards: number;
  /** Notes written as card lines, and notes written as their own files. */
  lines: number;
  noteFiles: number;
  cardTypes: string[];
  media: number;
  reviews: number;
  skipped: number;
  warnings: string[];
  /** Decks the imported cards are in. */
  decks: string[];
}

export interface ImportPlan {
  files: { path: string; text: string }[];
  cardTypes: { path: string; text: string }[];
  media: { path: string; data: Uint8Array }[];
  /** Review events, written to their own device folder so they merge with the hive's history. */
  device: string;
  events: ReviewEvent[];
  summary: ImportSummary;
}

/** Anki HTML to what Basalt keeps in notes: sounds and pictures become embeds, MathJax becomes $…$. */
export function convertField(html: string, mode: 'inline' | 'block', mediaFolder: string): string {
  const media = (name: string) => `![[${mediaFolder}/${name}]]`;
  let s = html
    .replace(/\[sound:([^\]]+)\]/g, (_m, f: string) => media(f.trim()))
    .replace(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi, (m, a?: string, b?: string, c?: string) => {
      const src = (a ?? b ?? c ?? '').trim();
      if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src)) return m;
      try {
        return media(decodeURIComponent(src));
      } catch {
        return media(src);
      }
    })
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, t: string) => `$${t.trim()}$`)
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, t: string) => `$$${t.trim()}$$`)
    .replace(/&nbsp;/g, ' ');
  if (mode === 'block') {
    s = s
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/div>\s*<div[^>]*>/gi, '\n')
      .replace(/<\/?div[^>]*>/gi, '\n')
      .replace(/\n{3,}/g, '\n\n');
  } else {
    s = s
      .replace(/\r?\n/g, ' ')
      .replace(/<\/div>\s*<div[^>]*>/gi, '<br>')
      .replace(/<\/?div[^>]*>/gi, '');
  }
  return s.trim();
}

/** Anki's default note type styling paints cards black on white; that fights the dark theme. */
function cleanCss(css: string): string {
  return css.replace(/\.card\s*\{[^}]*\}/, (rule) => rule.replace(/\s*color:\s*black;?/i, '').replace(/\s*background-color:\s*white;?/i, ''));
}

const norm = (s: string) => s.replace(/\s+/g, '');

/** Whether a note type is Basic, Basic and reversed, or Cloze in shape, so its notes can be card lines. */
function lineKind(m: AnkiModel): 'basic' | 'reverse' | 'cloze' | null {
  if (m.type === 1) return /\{\{cloze:[^}]+\}\}/.test(m.templates[0]?.qfmt ?? '') ? 'cloze' : null;
  if (m.fields.length !== 2) return null;
  const [f0, f1] = m.fields;
  const t = m.templates;
  const q0 = t[0] && norm(t[0].qfmt) === `{{${f0}}}` && t[0].afmt.includes(`{{${f1}}}`);
  if (t.length === 1 && q0) return 'basic';
  if (t.length === 2 && q0 && norm(t[1].qfmt) === `{{${f1}}}` && t[1].afmt.includes(`{{${f0}}}`)) return 'reverse';
  return null;
}

const SAFE_NAME = /[\\/:*?"<>|#^[\]]/g;
const slug = (s: string) => stripHtml(s).replace(/\s+/g, ' ').replace(SAFE_NAME, '-').trim().slice(0, 60).replace(/[.\s-]+$/, '');
const yamlStr = (s: string) => (/^[\w][\w .()/-]*$/.test(s) && !/^(true|false|null|yes|no|\d)/i.test(s) ? s : JSON.stringify(s));

/**
 * Plans an import: the notes, card types, media and review history to write. Nothing is written;
 * `applyImport` does that. Pure, so it can be checked without a hive.
 */
export function planAnkiImport(col: AnkiCollection, opts: ImportOptions = {}): ImportPlan {
  const folder = (opts.folder ?? 'Anki').replace(/\/+$/, '');
  const mediaFolder = (opts.mediaFolder ?? 'Attachments/Anki').replace(/\/+$/, '');
  const layout = opts.layout ?? 'lines';
  const now = opts.now ?? Date.now();
  const summary: ImportSummary = { notes: 0, cards: 0, lines: 0, noteFiles: 0, cardTypes: [], media: 0, reviews: 0, skipped: 0, warnings: [], decks: [] };
  const cardsByNote = new Map<number, AnkiCard[]>();
  for (const c of col.cards) cardsByNote.set(c.nid, [...(cardsByNote.get(c.nid) ?? []), c].sort((a, b) => a.ord - b.ord));
  const revlogByCard = new Map<number, AnkiRevlog[]>();
  for (const r of col.revlog) revlogByCard.set(r.cid, [...(revlogByCard.get(r.cid) ?? []), r]);
  const device = `import-${hashText(`${col.crt}\n${col.notes.length}\n${col.notes[0]?.id ?? ''}\n${col.notes[0]?.guid ?? ''}`)}`;

  const deckLines = new Map<string, string[]>();
  const files: ImportPlan['files'] = [];
  const usedPaths = new Set<string>();
  const types = new Map<string, { type: CardType; path: string; text: string }>();
  const events: ReviewEvent[] = [];
  /** Anki card id → Basalt card id. */
  const ids = new Map<number, string>();
  let lineMissed = 0;

  const typeFor = (m: AnkiModel): CardType => {
    const have = types.get(m.id);
    if (have) return have.type;
    const def: CardType = {
      name: m.name,
      fields: m.fields,
      templates: m.templates.map((t) => ({ name: t.name, front: t.qfmt, back: t.afmt })),
      css: cleanCss(m.css),
      cloze: m.type === 1,
    };
    // A built-in or existing type of the same name that's different gets a new name.
    let name = m.name.replace(SAFE_NAME, '-');
    const same = (t?: CardType) => !!t && JSON.stringify([t.fields, t.templates, t.css.trim(), t.cloze]) === JSON.stringify([def.fields, def.templates, def.css.trim(), def.cloze]);
    // Anki's own Basic and Cloze differ from Basalt's only in spacing and a plain `.card` style.
    const loose = (s: string) => s.replace(/<br\s*\/?>|["'\s]/gi, '');
    const sameBuiltin = (t?: CardType) =>
      !!t &&
      t.cloze === def.cloze &&
      JSON.stringify(t.fields) === JSON.stringify(def.fields) &&
      t.templates.length === def.templates.length &&
      t.templates.every((x, i) => loose(x.front) === loose(def.templates[i].front) && loose(x.back) === loose(def.templates[i].back)) &&
      /^\s*(\.card\s*\{[^}]*\}\s*)?$/.test(def.css);
    const existing = opts.existingTypes?.get(name.toLowerCase());
    if (same(existing) || (!existing && sameBuiltin(builtinCardType(name)))) {
      const t = { ...def, name: existing?.name ?? builtinCardType(name)!.name };
      types.set(m.id, { type: t, path: '', text: '' });
      return t;
    }
    if (existing || builtinCardType(name)) name = `${name} (Anki)`;
    for (let i = 2; opts.existingTypes?.has(name.toLowerCase()) || [...types.values()].some((x) => x.type.name.toLowerCase() === name.toLowerCase()); i++) name = `${m.name} (Anki ${i})`;
    const t = { ...def, name };
    types.set(m.id, { type: t, path: `Card types/${name}.md`, text: serializeCardType(t) });
    summary.cardTypes.push(name);
    return t;
  };

  for (const note of col.notes) {
    const model = col.models.get(note.mid);
    if (!model) {
      summary.warnings.push(`A note uses a note type that isn’t in the file; it was left out.`);
      summary.skipped++;
      continue;
    }
    const cards = cardsByNote.get(note.id) ?? [];
    const deckName = (cards[0] && col.decks.get(cards[0].did)) || note.deck || opts.deck || 'Default';
    const deck = normalizeDeck(deckName);
    const key = `c-${note.id.toString(36)}`;
    if (opts.existingKeys?.has(key)) {
      summary.skipped++;
      continue;
    }
    const firstPlain = stripHtml(note.fields[0] ?? '').trim();
    if (opts.duplicates !== 'keep' && opts.existingFronts?.has(`${deck}\u0000${firstPlain}`)) {
      summary.skipped++;
      continue;
    }
    if (new Set(cards.map((c) => c.did)).size > 1) summary.warnings.push(`Some notes had cards in more than one deck; each note now uses the deck of its first card.`);
    summary.notes++;
    if (!summary.decks.includes(deck)) summary.decks.push(deck);

    // Anki writes nested tags as `a::b`; Basalt as `a/b`.
    const tags = [...new Set(note.tags.map((t) => t.split('::').filter(Boolean).join('/')).filter(Boolean))];
    const kind = layout === 'lines' ? lineKind(model) : null;
    let line: string | null = null;
    let made: CardRecord[] = [];
    if (kind) {
      const v = model.fields.map((_, i) => convertField(note.fields[i] ?? '', 'inline', mediaFolder));
      const clozeField = kind === 'cloze' ? model.fields.indexOf(/\{\{cloze:([^}]+)\}\}/.exec(model.templates[0].qfmt)![1].trim()) : -1;
      const extras = kind === 'cloze' && v.some((x, i) => i !== clozeField && x);
      if (!extras && (kind !== 'cloze' || clozeField >= 0)) {
        line = kind === 'cloze' ? `${v[clozeField]} ^${key}` : `${v[0]} ${kind === 'reverse' ? ':::' : '::'} ${v[1]} ^${key}`;
        made = parseCards(line, 'x.md');
        const expect = kind === 'cloze' ? cards.length || made.length : kind === 'reverse' ? 2 : 1;
        // The line must read back as the same cards (no stray `::` in a field).
        if (made.length !== expect || made.some((c) => c.key !== key) || (kind !== 'cloze' && (made[0].front !== v[0] || made[0].back !== v[1]))) {
          line = null;
          lineMissed++;
        }
      }
    }
    if (line) {
      // Notes with the same deck and tags share one file, whose tags they get.
      const group = `${deck}\u0000${[...tags].sort().join(' ')}`;
      deckLines.set(group, [...(deckLines.get(group) ?? []), line]);
      summary.lines++;
      for (const c of cards) ids.set(c.id, kind === 'cloze' ? `${key}/c${c.ord + 1}` : c.ord === 1 ? `${key}/r` : key);
      summary.cards += made.length;
    } else {
      const type = typeFor(model);
      const sections = model.fields
        .map((f, i) => ({ f, v: convertField(note.fields[i] ?? '', 'block', mediaFolder) }))
        .filter((x) => x.v)
        .map((x) => `## ${x.f}\n\n${x.v}\n`);
      const fm = [`cardtype: ${yamlStr(type.name)}`, `deck: ${yamlStr(deckName)}`, `card-id: ${key}`];
      if (tags.length) fm.push(`tags: [${tags.map(yamlStr).join(', ')}]`);
      if (note.guid) fm.push(`anki-guid: ${JSON.stringify(note.guid)}`);
      const text = `---\n${fm.join('\n')}\n---\n${sections.length ? `\n${sections.join('\n')}` : ''}`;
      const base = slug(note.fields[model.sortf] ?? note.fields[0] ?? '') || `Note ${note.id}`;
      let path = `${folder}/${deck}/${base}.md`;
      for (let i = 2; usedPaths.has(path.toLowerCase()); i++) path = `${folder}/${deck}/${base} ${i}.md`;
      usedPaths.add(path.toLowerCase());
      files.push({ path, text });
      summary.noteFiles++;
      const got = parseCards(text, path, { cardType: (n) => (n.toLowerCase() === type.name.toLowerCase() ? type : undefined) });
      summary.cards += got.length;
      for (const c of cards) ids.set(c.id, type.cloze ? `${key}/c${c.ord + 1}` : c.ord ? `${key}/t${c.ord}` : key);
    }

    if (opts.scheduling !== false) {
      let seq = 0;
      for (const c of cards) {
        const id = ids.get(c.id);
        if (!id) continue;
        for (const r of revlogByCard.get(c.id) ?? []) {
          // Manual changes (4) and reschedules (5) aren't answers; 0 is a reschedule in old files.
          if (r.type >= 4 || r.ease < 1) continue;
          // The first scheduler had three buttons while learning: its 3 is Easy.
          const rating = (col.schedVer === 1 && (r.type === 0 || r.type === 2) && r.ease === 3 ? 4 : Math.min(4, r.ease)) as ReviewRating;
          events.push({ v: 1, id: `${device}:${r.id}:${seq++}`, t: r.id, card: id, k: 'review', r: rating, ...(r.time > 0 ? { ms: Math.min(r.time, 600000) } : {}) });
          summary.reviews++;
        }
        if (c.dueAt && c.type === 2) {
          // No history, only where the card stands: a review card due then, with that interval.
          const t = Math.min(c.lastAt || now, c.dueAt - 1);
          events.push({ v: 1, id: `${device}:${t}:${seq++}`, t, card: id, k: 'due', at: c.dueAt, ivl: c.ivl });
        }
        if (c.queue === 0 || c.type === 0) events.push({ v: 1, id: `${device}:${now}:${seq++}`, t: now, card: id, k: 'reposition', pos: c.due });
        if (c.queue === -1) events.push({ v: 1, id: `${device}:${now}:${seq++}`, t: now, card: id, k: 'suspend' });
        const flag = c.flags & 7;
        if (flag >= 1 && flag <= 6) events.push({ v: 1, id: `${device}:${now}:${seq++}`, t: now, card: id, k: 'flag', f: flag as 1 });
      }
    }
  }
  if (lineMissed) summary.warnings.push(`${lineMissed} note${lineMissed === 1 ? '' : 's'} had text that can’t sit on one card line, so ${lineMissed === 1 ? 'it was' : 'they were'} written as notes.`);
  summary.warnings = [...new Set(summary.warnings)];

  const groups = [...deckLines].reverse();
  for (const [group, lines] of groups) {
    const [deck, tagText] = group.split('\u0000');
    const tags = tagText ? tagText.split(' ') : [];
    const deckName = deck.split('/').join('::');
    const base = tags.length ? `${deck} (${slug(tags.join(', ')) || 'tagged'})` : deck;
    let path = `${folder}/${base}.md`;
    for (let i = 2; usedPaths.has(path.toLowerCase()); i++) path = `${folder}/${base} ${i}.md`;
    usedPaths.add(path.toLowerCase());
    const title = tags.length ? `${deck.split('/').pop()}: ${tags.join(', ')}` : deck.split('/').pop();
    files.unshift({ path, text: `---\ndeck: ${yamlStr(deckName)}\ntags: [${['cards', ...tags].map(yamlStr).join(', ')}]\n---\n# ${title}\n\n${lines.join('\n')}\n` });
  }
  const media = [...col.media].map(([name, data]) => ({ path: `${mediaFolder}/${name}`, data }));
  summary.media = media.length;
  return { files, cardTypes: [...types.values()].filter((t) => t.path).map(({ path, text }) => ({ path, text })), media, device, events: events.sort((a, b) => a.t - b.t), summary };
}

/** Writes a planned import into the hive. New files never replace old ones; media of the same name is kept. */
export async function applyImport(hive: Hive, plan: ImportPlan): Promise<ImportSummary> {
  for (const t of plan.cardTypes) if (!hive.exists(t.path)) await hive.write(t.path, t.text);
  for (const m of plan.media) if (!hive.exists(m.path)) await hive.writeBinary(m.path, m.data);
  for (const f of plan.files) await hive.write(hive.availablePath(f.path), f.text);
  const byMonth = new Map<string, ReviewEvent[]>();
  for (const e of plan.events) {
    const d = new Date(e.t);
    const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    byMonth.set(k, [...(byMonth.get(k) ?? []), e]);
  }
  for (const [month, events] of byMonth) await hive.appendConfigText(`${REVIEW_LOG_DIR}/${plan.device}/${month}.jsonl`, events.map((e) => `${JSON.stringify(e)}\n`).join(''));
  return plan.summary;
}

/** Imports a .apkg, .colpkg, .csv, .tsv or .txt file (or a Mnemosyne .cards or .xml file) into the hive and replays the history. */
export async function importAnkiFile(store: ReviewStore, file: string, opts: ImportOptions = {}): Promise<ImportSummary> {
  const data = readFileSync(file);
  const ext = extOf(file);
  const types = new Map(store.cardTypes().map((t) => [t.name.toLowerCase(), t]));
  const col =
    ext === 'apkg' || ext === 'colpkg'
      ? await readAnkiPackage(data)
      : ext === 'cards' || ext === 'xml'
        ? readMnemosyne(new Uint8Array(data))
        : readAnkiCsv(data.toString('utf8'), { deck: opts.deck, types: (n) => types.get(n.toLowerCase()) });
  const cards = store.cards();
  const plan = planAnkiImport(col, {
    ...(ext === 'cards' || ext === 'xml' ? { mediaFolder: 'Attachments/Mnemosyne' } : {}),
    ...opts,
    existingKeys: new Set(cards.map((c) => c.key)),
    existingFronts: new Set(cards.map((c) => `${c.deck}\u0000${stripHtml(c.template ? (Object.values(c.template.fields)[0] ?? '') : c.front).trim()}`)),
    existingTypes: new Map(store.cardTypes().filter((t) => t.path).map((t) => [t.name.toLowerCase(), t])),
  });
  const summary = await applyImport(store.hive, plan);
  store.reparseAll();
  await store.reloadLogs();
  return summary;
}

// ---------- export ----------

export interface ExportOptions {
  /** Bring review history and due dates (otherwise every card is new). */
  scheduling?: boolean;
  now?: number;
}

export interface ExportSummary {
  notes: number;
  cards: number;
  media: number;
  /** Cards that can't go into an Anki package (image occlusions). */
  skipped: number;
}

const ANSWER = '{{FrontSide}}\n\n<hr id=answer>\n\n';
const DEFAULT_CSS = '.card {\n  font-family: arial;\n  font-size: 20px;\n  text-align: center;\n}\n';

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`;

interface ModelSpec {
  id: number;
  name: string;
  cloze: boolean;
  fields: string[];
  templates: { name: string; front: string; back: string }[];
  css: string;
}

function modelJson(m: ModelSpec, now: number): Row {
  return {
    id: m.id,
    name: m.name,
    type: m.cloze ? 1 : 0,
    mod: Math.floor(now / 1000),
    usn: -1,
    sortf: 0,
    did: 1,
    tmpls: m.templates.map((t, ord) => ({ name: t.name, ord, qfmt: t.front, afmt: t.back, did: null, bqfmt: '', bafmt: '' })),
    flds: m.fields.map((name, ord) => ({ name, ord, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] })),
    css: m.css || DEFAULT_CSS,
    latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
    latexPost: '\\end{document}',
    latexsvg: false,
    req: m.templates.map((t, ord) => [ord, 'any', m.fields.map((f, i) => (t.front.includes(`{{${f}}}`) || t.front.includes(`:${f}}}`) ? i : -1)).filter((i) => i >= 0)]),
    tags: [],
    vers: [],
  };
}

function deckJson(id: number, name: string, now: number): Row {
  return { id, name, mod: Math.floor(now / 1000), usn: -1, desc: '', dyn: 0, conf: 1, collapsed: false, browserCollapsed: false, extendNew: 0, extendRev: 0, newToday: [0, 0], revToday: [0, 0], lrnToday: [0, 0], timeToday: [0, 0] };
}

const DCONF = (now: number) => ({
  1: {
    id: 1,
    name: 'Default',
    mod: Math.floor(now / 1000),
    usn: -1,
    maxTaken: 60,
    autoplay: true,
    timer: 0,
    replayq: true,
    dyn: false,
    new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
    lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
    rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
  },
});

/** The note an Anki package needs for a card's source, with its cards. */
interface ExportNote {
  key: string;
  model: ModelSpec;
  fields: string[];
  tags: string[];
  deck: string;
  cards: CardRecord[];
}

/**
 * Writes cards as a .apkg (the older package layout, which every Anki version and AnkiDroid read).
 * Card lines become Basic, Basic (and reversed card) or Cloze notes; cards a card type makes
 * use a note type made from it. Markdown is turned into HTML and pictures and sounds go along.
 */
export async function exportApkg(store: ReviewStore, cards: CardRecord[], opts: ExportOptions = {}): Promise<{ data: Uint8Array; summary: ExportSummary }> {
  const now = opts.now ?? Date.now();
  const hive = store.hive;
  const summary: ExportSummary = { notes: 0, cards: 0, media: 0, skipped: 0 };
  const media = new Map<string, string>(); // hive path → name in the package
  const mediaName = (path: string) => {
    let name = media.get(path);
    if (!name) {
      const base = path.split('/').pop()!;
      name = [...media.values()].includes(base) ? `${hashText(path)}-${base}` : base;
      media.set(path, name);
    }
    return name;
  };
  const AUDIO = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac', 'opus', 'webm']);
  const html = (md: string, notePath: string) => {
    const out = renderMarkdown(md, {
      sourcePath: notePath,
      resolve: (t, src) => hive.resolve(t, src),
      fileUrl: (p) => encodeURI(mediaName(p)),
      embed: (path, target) => {
        if (!path) return escapeText(target);
        if (AUDIO.has(extOf(path))) return `[sound:${mediaName(path)}]`;
        return null;
      },
      math: (tex, display) => (display ? `\\[${tex}\\]` : `\\(${tex}\\)`),
    }).trim();
    const one = /^<p\b[^>]*>([\s\S]*)<\/p>$/.exec(out);
    return one && !/<\/?p\b/.test(one[1]) ? one[1] : out;
  };

  // Note types.
  let modelId = Math.floor(now / 1000) * 1000;
  const builtins = {
    basic: { id: modelId++, name: 'Basic', cloze: false, fields: ['Front', 'Back'], templates: [{ name: 'Card 1', front: '{{Front}}', back: `${ANSWER}{{Back}}` }], css: '' },
    reverse: {
      id: modelId++,
      name: 'Basic (and reversed card)',
      cloze: false,
      fields: ['Front', 'Back'],
      templates: [
        { name: 'Card 1', front: '{{Front}}', back: `${ANSWER}{{Back}}` },
        { name: 'Card 2', front: '{{Back}}', back: `${ANSWER}{{Front}}` },
      ],
      css: '',
    },
    cloze: { id: modelId++, name: 'Cloze', cloze: true, fields: ['Text', 'Back Extra'], templates: [{ name: 'Cloze', front: '{{cloze:Text}}', back: '{{cloze:Text}}<br>\n{{Back Extra}}' }], css: '' },
  } satisfies Record<string, ModelSpec>;
  const typeModels = new Map<string, ModelSpec>();
  const used = new Set<ModelSpec>();

  // Group cards into notes by their source.
  const notes = new Map<string, ExportNote>();
  for (const c of cards) {
    if (c.kind === 'occlusion') {
      summary.skipped++;
      continue;
    }
    const id = `${c.notePath}\u0000${c.key}`;
    let n = notes.get(id);
    if (!n) {
      const tags = (hive.notes.get(c.notePath)?.tags ?? []).filter((t) => t.toLowerCase() !== 'cards' && !t.toLowerCase().startsWith('cards/'));
      if (c.template) {
        const type = store.cardType(c.template.type);
        if (!type) {
          summary.skipped++;
          continue;
        }
        let m = typeModels.get(type.name);
        if (!m) {
          m = { id: modelId++, name: type.name, cloze: type.cloze, fields: type.fields, templates: type.templates, css: type.css };
          typeModels.set(type.name, m);
        }
        n = { key: c.key, model: m, fields: type.fields.map((f) => html(c.template!.fields[f] ?? '', c.notePath)), tags, deck: c.deck, cards: [] };
      } else if (c.kind === 'cloze') {
        const src = hive.text(c.notePath)?.split('\n')[c.line] ?? '';
        const body = src.replace(/[ \t]\^[A-Za-z0-9-]+[ \t]*$/, '').replace(/^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?|>[ \t]?)/, '');
        n = { key: c.key, model: builtins.cloze, fields: [html(body, c.notePath), ''], tags, deck: c.deck, cards: [] };
      } else {
        const fwd = c.kind === 'reverse' ? { front: c.back, back: c.front } : { front: c.front, back: c.back };
        n = { key: c.key, model: builtins.basic, fields: [html(fwd.front, c.notePath), html(fwd.back, c.notePath)], tags, deck: c.deck, cards: [] };
      }
      notes.set(id, n);
    }
    if (c.kind === 'reverse') n.model = builtins.reverse;
    n.cards.push(c);
  }
  for (const n of notes.values()) used.add(n.model);

  // Decks.
  const deckIds = new Map<string, number>([['Default', 1]]);
  let deckId = Math.floor(now / 1000) * 1000 + 100;
  const deckFor = (deck: string) => {
    // Parents first, so Anki shows the tree.
    const parts = deck.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join('/');
      if (!deckIds.has(p)) deckIds.set(p, deckId++);
    }
    return deckIds.get(deck)!;
  };

  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'basalt-anki-out-'));
  const file = join(dir, 'collection.anki2');
  const sql = new DatabaseSync(file);
  try {
    sql.exec(SCHEMA);
    const crt = Math.floor(new Date(new Date(now).setHours(4, 0, 0, 0)).getTime() / 1000);
    const day = (t: number) => Math.floor((t / 1000 - crt) / 86400);
    const insNote = sql.prepare('INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, \'\')');
    const insCard = sql.prepare('INSERT INTO cards VALUES (?, ?, ?, ?, ?, -1, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, \'\')');
    const insRev = sql.prepare('INSERT INTO revlog VALUES (?, ?, -1, ?, ?, ?, ?, ?, ?)');
    const takenRev = new Set<number>();
    let noteId = now;
    let cardId = now;
    let newPos = 0;
    const mod = Math.floor(now / 1000);
    for (const n of notes.values()) {
      const nid = noteId++;
      const first = stripHtml(n.fields[0] ?? '');
      const csum = Number.parseInt(createHash('sha1').update(first).digest('hex').slice(0, 8), 16);
      const guid = hashText(`${n.key}\n${nid}`).padStart(8, '0').slice(0, 10);
      insNote.run(nid, guid, n.model.id, mod, n.tags.length ? ` ${n.tags.join(' ')} ` : '', n.fields.join('\x1f'), first, csum);
      summary.notes++;
      const did = deckFor(n.deck);
      for (const c of n.cards) {
        const cid = cardId++;
        const ord = c.kind === 'cloze' ? c.ord - 1 : c.template ? (c.template.cloze ? c.template.cloze - 1 : c.template.ord) : c.kind === 'reverse' ? 1 : 0;
        const info = opts.scheduling === false ? null : store.cardInfo(c.id, now);
        let type = 0;
        let queue = 0;
        let due = newPos++;
        let ivl = 0;
        let reps = 0;
        let lapses = 0;
        if (info && info.state !== 'new' && info.due !== null) {
          reps = info.reps;
          lapses = info.lapses;
          if (info.state === 'review') {
            type = 2;
            queue = 2;
            due = day(info.due);
            ivl = Math.max(1, Math.round(info.interval));
          } else {
            type = info.state === 'relearning' ? 3 : 1;
            queue = 1;
            due = Math.floor(info.due / 1000);
          }
        }
        if (info?.suspended) queue = -1;
        else if (info?.buried) queue = -3;
        insCard.run(cid, nid, did, ord, mod, type, queue, due, ivl, 2500, reps, lapses, info?.flag ?? 0);
        summary.cards++;
        if (!info) continue;
        let lastIvl = 0;
        for (const h of info.history) {
          if (!('r' in h)) continue;
          let id = h.t;
          while (takenRev.has(id)) id++;
          takenRev.add(id);
          const ivlOut = h.ivl >= 1 ? Math.round(h.ivl) : -Math.round(h.ivl * 86400);
          const rtype = h.before === 'new' || h.before === 'learning' ? 0 : h.before === 'relearning' ? 2 : 1;
          insRev.run(id, cid, h.r, ivlOut, lastIvl, 2500, Math.min(h.ms ?? 0, 60000), rtype);
          lastIvl = ivlOut;
        }
      }
    }
    const models = Object.fromEntries([...used].map((m) => [String(m.id), modelJson(m, now)]));
    const decks = Object.fromEntries([...deckIds].map(([name, id]) => [String(id), deckJson(id, name.split('/').join('::'), now)]));
    const conf = { activeDecks: [1], curDeck: 1, newSpread: 0, collapseTime: 1200, timeLim: 0, estTimes: true, dueCounts: true, curModel: null, nextPos: newPos + 1, sortType: 'noteFld', sortBackwards: false, addToCur: true, schedVer: 2 };
    sql.prepare('INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, \'{}\')').run(crt, now, now, JSON.stringify(conf), JSON.stringify(models), JSON.stringify(decks), JSON.stringify(DCONF(now)));
  } finally {
    sql.close();
  }
  const entries: Record<string, Uint8Array> = { 'collection.anki2': readFileSync(file) };
  rmSync(dir, { recursive: true, force: true });
  const map: Record<string, string> = {};
  let i = 0;
  for (const [path, name] of media) {
    if (!hive.exists(path)) continue;
    entries[String(i)] = new Uint8Array(await hive.readBinary(path));
    map[String(i)] = name;
    i++;
  }
  entries.media = strToU8(JSON.stringify(map));
  summary.media = i;
  return { data: zipSync(entries, { level: 6 }), summary };
}

function escapeText(s: string): string {
  return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
}

/** Cards as tab-separated text Anki can import: front, back, deck and tags, with Anki's header lines. */
export function exportCsv(store: ReviewStore, cards: CardRecord[]): { text: string; count: number } {
  const cell = (s: string) => (/[\t\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const rows: string[] = [];
  const seen = new Set<string>();
  for (const c of cards) {
    if (c.kind === 'occlusion' || c.kind === 'reverse') continue;
    const id = `${c.notePath}\u0000${c.key}\u0000${c.kind === 'cloze' || c.template ? '' : c.ord}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const tags = (store.hive.notes.get(c.notePath)?.tags ?? []).filter((t) => t.toLowerCase() !== 'cards').join(' ');
    let front = c.front;
    let back = c.back;
    if (c.template) {
      // A card type note goes as its first two fields.
      const t = store.cardType(c.template.type);
      const names = t?.fields ?? Object.keys(c.template.fields);
      front = c.template.fields[names[0]] ?? '';
      back = c.template.fields[names[1]] ?? '';
    } else if (c.kind === 'cloze') {
      const src = store.hive.text(c.notePath)?.split('\n')[c.line] ?? '';
      front = src.replace(/[ \t]\^[A-Za-z0-9-]+[ \t]*$/, '').trim();
      back = '';
    }
    rows.push([front, back, c.deck.split('/').join('::'), tags].map(cell).join('\t'));
  }
  const header = ['#separator:tab', '#html:false', '#columns:Front\tBack\tDeck\tTags', '#deck column:3', '#tags column:4'];
  return { text: `${[...header, ...rows].join('\n')}\n`, count: rows.length };
}
