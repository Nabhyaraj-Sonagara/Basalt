// Flashcards written inside ordinary Markdown notes. Isomorphic: safe in the renderer.
//
//   Question :: Answer                 one card
//   Question ::: Answer                two cards (forward and reverse)
//   Front lines / ? / back lines       one multi-line card (?? for both directions)
//   Text with {{c1::cloze::hint}}      one card per cloze number
//
// A card's identity is its block id (`^c-x7k2ab`), written at the end of the card when it is
// first reviewed. Until then it has a provisional id hashed from its note and text.
import { maskNonContent, splitFrontmatter } from './parse';
import { dirOf } from './resolve';
import { builtinCardType, noteFields, renderTemplate, stripHtml, templateCards, type CardType } from './card-types';
import { occlusionGroups, occlusionLabel, parseOcclusion, type Occlusion } from './occlusion';

export type CardKind = 'basic' | 'reverse' | 'cloze' | 'template' | 'occlusion';

/** Where a card's stable id is written: at the end of its line, on a line after its block, or in the note's properties. */
export type CardIdPlace = 'line' | 'after' | 'frontmatter';

export interface TemplateCardData {
  /** Card type name. */
  type: string;
  /** Template name (`Card 1`, …). */
  name: string;
  ord: number;
  cloze?: number;
  /** Field values, Markdown. */
  fields: Record<string, string>;
}

export interface CardRecord {
  /** Stable id (`c-x7k2ab`, `c-x7k2ab/r`, `c-x7k2ab/c2`) or provisional (`h-…`). */
  id: string;
  /** Id shared by every card made from the same source (the forward/reverse pair, or all clozes). */
  key: string;
  notePath: string;
  /** 0-based first line of the card's source. */
  line: number;
  /** 0-based last line: where the block id is written. */
  endLine: number;
  kind: CardKind;
  /** 0 = forward, 1 = reverse; for cloze cards the cloze number. */
  ord: number;
  /** Markdown shown on the question side. */
  front: string;
  /** Markdown shown on the answer side. */
  back: string;
  /** Deck path, `/`-separated, e.g. `Languages/French`. */
  deck: string;
  /** The block id on the card's source, if it has one. */
  blockId?: string;
  provisional: boolean;
  /** Where the stable id goes (default: the end of `endLine`). */
  idAt?: CardIdPlace;
  /** Cards made by a card type. */
  template?: TemplateCardData;
  /** Image occlusion cards: the block and the group of shapes this card asks about. */
  occlusion?: { data: Occlusion; group: number };
}

export interface CardNoteInfo {
  frontmatter: Record<string, unknown>;
  tags: string[];
}

export const DEFAULT_DECK = 'Default';

/** Whether a note's cards count: tagged #cards (or #cards/…), or `cards: true`, or scope 'all'. */
export function isCardNote(meta: CardNoteInfo, scope: 'tagged' | 'all' = 'tagged'): boolean {
  if (scope === 'all') return true;
  if (typeof meta.frontmatter.cardtype === 'string' && meta.frontmatter.cardtype.trim()) return true;
  const fm = meta.frontmatter.cards;
  if (fm === true || fm === 'true') return true;
  return meta.tags.some((t) => t.toLowerCase() === 'cards' || t.toLowerCase().startsWith('cards/'));
}

/** `deck:` frontmatter if present, else the note's folder, else Default. */
export function deckOf(notePath: string, frontmatter: Record<string, unknown> = {}): string {
  const fm = frontmatter.deck;
  if (typeof fm === 'string' && fm.trim()) return normalizeDeck(fm);
  return dirOf(notePath) || DEFAULT_DECK;
}

export function normalizeDeck(deck: string): string {
  return deck
    .split(/::|\//)
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/') || DEFAULT_DECK;
}

/** Whether `deck` is `parent` or inside it. */
export function inDeck(deck: string, parent: string): boolean {
  return !parent || deck === parent || deck.startsWith(`${parent}/`);
}

/** FNV-1a, base 36. Stable across platforms. */
export function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** A fresh block id for a card: `c-` and six base-36 characters. */
export function newCardBlockId(random: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(random() * 36)];
  return `c-${s}`;
}

/** Card ids for a source: ids that start `c-` are global; other block ids are scoped to the note. */
export function cardKey(notePath: string, blockId: string | undefined, source: string): { key: string; provisional: boolean } {
  if (blockId && /^c-[a-z0-9]+$/i.test(blockId)) return { key: blockId, provisional: false };
  if (blockId) return { key: `${notePath}#^${blockId}`, provisional: false };
  return { key: `h-${hashText(`${notePath}\n${source}`)}`, provisional: true };
}

// ---------- cloze ----------

type ClozeNode = string | { nums: number[]; hint?: string; children: ClozeNode[] };

const OPEN = /\{\{c(\d+(?:,\s*\d+)*)::/y;

/** Parses `{{cN::text::hint}}` (nested allowed) into a tree. Unclosed markup stays as text. */
export function parseCloze(text: string): ClozeNode[] {
  let i = 0;
  const parse = (depth: number): { nodes: ClozeNode[]; closed: boolean } => {
    const nodes: ClozeNode[] = [];
    let buf = '';
    const flush = () => {
      if (buf) nodes.push(buf);
      buf = '';
    };
    while (i < text.length) {
      OPEN.lastIndex = i;
      const m = OPEN.exec(text);
      if (m) {
        const start = i;
        i += m[0].length;
        const inner = parse(depth + 1);
        if (!inner.closed) {
          // Not a real cloze: keep the source text.
          buf += text.slice(start, i);
          continue;
        }
        flush();
        const nums = m[1].split(',').map((n) => Number(n.trim()));
        // A hint is the text after the last top-level `::` in the cloze.
        let hint: string | undefined;
        const last = inner.nodes[inner.nodes.length - 1];
        if (typeof last === 'string') {
          const k = last.lastIndexOf('::');
          if (k !== -1) {
            hint = last.slice(k + 2);
            const rest = last.slice(0, k);
            inner.nodes.splice(inner.nodes.length - 1, 1, ...(rest ? [rest] : []));
          }
        }
        nodes.push({ nums, hint, children: inner.nodes });
        continue;
      }
      if (depth > 0 && text.startsWith('}}', i)) {
        i += 2;
        flush();
        return { nodes, closed: true };
      }
      buf += text[i++];
    }
    flush();
    return { nodes, closed: false };
  };
  const out: ClozeNode[] = [];
  while (i < text.length) {
    const r = parse(0);
    out.push(...r.nodes);
  }
  return out;
}

export function clozeNumbers(text: string): number[] {
  const nums = new Set<number>();
  const walk = (ns: ClozeNode[]) => {
    for (const n of ns) {
      if (typeof n === 'string') continue;
      n.nums.forEach((x) => nums.add(x));
      walk(n.children);
    }
  };
  walk(parseCloze(text));
  return [...nums].filter((n) => n > 0).sort((a, b) => a - b);
}

export function hasCloze(text: string): boolean {
  return /\{\{c\d+(?:,\s*\d+)*::/.test(text);
}

/**
 * Markdown for one side of cloze card `n`: the active cloze becomes `[…]` (or `[hint]`) on
 * the front and is highlighted on the back; other clozes show their text.
 */
export function renderCloze(text: string, n: number, side: 'front' | 'back'): string {
  const render = (ns: ClozeNode[]): string =>
    ns
      .map((node) => {
        if (typeof node === 'string') return node;
        const active = node.nums.includes(n);
        if (!active) return render(node.children);
        if (side === 'front') return `<span class="cloze">[${node.hint ? node.hint : '…'}]</span>`;
        return `<span class="cloze">${render(node.children)}</span>`;
      })
      .join('');
  return render(parseCloze(text));
}

/** The text with all cloze markup removed (every cloze revealed). */
export function stripCloze(text: string): string {
  const render = (ns: ClozeNode[]): string => ns.map((node) => (typeof node === 'string' ? node : render(node.children))).join('');
  return render(parseCloze(text));
}

// ---------- parsing ----------

const BLOCK_ID = /[ \t]\^([A-Za-z0-9-]+)[ \t]*$/;
const LIST_PREFIX = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?|>[ \t]?)/;

function stripBlockId(line: string): { text: string; id?: string } {
  const m = BLOCK_ID.exec(line);
  return m ? { text: line.slice(0, m.index), id: m[1] } : { text: line };
}

/** Position of a `::`/`:::` separator in a masked line, ignoring [[links]], {{clozes}} and `://`. */
function findSeparator(masked: string): { at: number; len: 2 | 3 } | null {
  let depthLink = 0;
  let depthCloze = 0;
  for (let i = 0; i < masked.length; i++) {
    if (masked.startsWith('[[', i)) {
      depthLink++;
      i++;
      continue;
    }
    if (depthLink && masked.startsWith(']]', i)) {
      depthLink--;
      i++;
      continue;
    }
    if (masked.startsWith('{{', i)) {
      depthCloze++;
      i++;
      continue;
    }
    if (depthCloze && masked.startsWith('}}', i)) {
      depthCloze--;
      i++;
      continue;
    }
    if (depthLink || depthCloze) continue;
    if (masked[i] === ':' && masked[i + 1] === ':' && masked[i - 1] !== ':') {
      const len = masked[i + 2] === ':' ? 3 : 2;
      const after = masked[i + len];
      if (after === ':' || after === '/') return null;
      // Needs a space on at least one side, so `std::vector` or `a:::b` aren't cards.
      if (!/\s/.test(masked[i - 1] ?? ' ') && !/\s/.test(after ?? ' ')) continue;
      return { at: i, len };
    }
  }
  return null;
}

/**
 * Finds the cards in a note. Code blocks, comments and math blocks are skipped.
 * Pass `deck` to override the deck (otherwise it comes from the note's frontmatter or folder).
 */
export function parseCards(text: string, notePath: string, opts: { deck?: string; cardType?: (name: string) => CardType | undefined } = {}): CardRecord[] {
  const fm = splitFrontmatter(text);
  const deck = opts.deck ?? deckOf(notePath, fm.frontmatter ?? {});
  const typeName = fm.frontmatter?.cardtype ?? fm.frontmatter?.['card-type'];
  if (typeof typeName === 'string' && typeName.trim()) {
    const type = opts.cardType?.(typeName.trim()) ?? builtinCardType(typeName);
    return type ? templateNoteCards(text, notePath, deck, type, fm.frontmatter ?? {}) : [];
  }
  const masked = maskNonContent(text, fm.bodyStart).split('\n');
  const lines = text.split('\n');
  const cards: CardRecord[] = [];
  const seen = new Map<string, number>();
  const blank = (i: number) => !masked[i] || !masked[i].trim();

  const add = (start: number, end: number, source: string, blockId: string | undefined, make: (key: string) => Omit<CardRecord, 'key' | 'notePath' | 'line' | 'endLine' | 'deck' | 'blockId' | 'provisional'>[]) => {
    let { key, provisional } = cardKey(notePath, blockId, source);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n > 1) key = `${key}-${n}`;
    for (const c of make(key)) cards.push({ ...c, key, notePath, line: start, endLine: end, deck, blockId, provisional });
  };

  const used = new Set<number>();
  // Image occlusion blocks: ```occlusion … ``` with an optional `^id` line after.
  for (let i = 0; i < lines.length; i++) {
    const open = /^(`{3,}|~{3,})\s*occlusion\s*$/.exec(lines[i].replace(/\r$/, ''));
    if (!open) continue;
    let close = i + 1;
    while (close < lines.length && !new RegExp(`^${open[1][0] === '`' ? '`' : '~'}{${open[1].length},}\\s*$`).test(lines[close].replace(/\r$/, ''))) close++;
    if (close >= lines.length) break;
    const body = lines.slice(i + 1, close).join('\n');
    const data = parseOcclusion(body);
    const idLine = /^\^([A-Za-z0-9-]+)\s*$/.exec(lines[close + 1] ?? '');
    if (data) {
      let { key, provisional } = cardKey(notePath, idLine?.[1], body);
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n > 1) key = `${key}-${n}`;
      for (const g of occlusionGroups(data)) {
        const label = occlusionLabel(data, g);
        cards.push({ id: `${key}/o${g}`, key, notePath, line: i, endLine: close, kind: 'occlusion', ord: g, front: `Image occlusion: ${label}?`, back: label, deck, blockId: idLine?.[1], provisional, idAt: 'after', occlusion: { data, group: g } });
      }
    }
    for (let k = i; k <= close + (idLine ? 1 : 0); k++) used.add(k);
    i = close;
  }
  // Multi-line cards: a paragraph, a line with only ? or ??, then the answer up to a blank line.
  for (let i = 0; i < lines.length; i++) {
    const sep = masked[i]?.trim();
    if (sep !== '?' && sep !== '??') continue;
    let s = i;
    while (s > 0 && !blank(s - 1) && !used.has(s - 1) && !/^#{1,6}\s/.test(masked[s - 1])) s--;
    let e = i;
    while (e + 1 < lines.length && !blank(e + 1)) e++;
    if (s === i || e === i) continue;
    const last = stripBlockId(lines[e]);
    const front = lines.slice(s, i).join('\n').trim();
    const back = [...lines.slice(i + 1, e), last.text].join('\n').trim();
    if (!front || !back) continue;
    for (let k = s; k <= e; k++) used.add(k);
    const reverse = sep === '??';
    add(s, e, `${front}\n?\n${back}`, last.id, (key) => [
      { id: key, kind: 'basic', ord: 0, front, back },
      ...(reverse ? [{ id: `${key}/r`, kind: 'reverse' as const, ord: 1, front: back, back: front }] : []),
    ]);
  }

  // Single-line cards and cloze lines.
  for (let i = 0; i < lines.length; i++) {
    if (used.has(i) || blank(i)) continue;
    const { text: raw, id } = stripBlockId(lines[i]);
    const mline = masked[i].slice(0, raw.length);
    const prefix = LIST_PREFIX.exec(raw)?.[0].length ?? 0;
    if (/^#{1,6}\s/.test(raw)) continue;
    const body = raw.slice(prefix);
    if (hasCloze(mline)) {
      const nums = clozeNumbers(body);
      if (!nums.length) continue;
      add(i, i, body, id, (key) =>
        nums.map((n) => ({ id: `${key}/c${n}`, kind: 'cloze' as const, ord: n, front: renderCloze(body, n, 'front'), back: renderCloze(body, n, 'back') })),
      );
      continue;
    }
    const sep = findSeparator(mline.slice(prefix));
    if (!sep) continue;
    const front = body.slice(0, sep.at).trim();
    const back = body.slice(sep.at + sep.len).trim();
    if (!front || !back) continue;
    add(i, i, body, id, (key) => [
      { id: key, kind: 'basic', ord: 0, front, back },
      ...(sep.len === 3 ? [{ id: `${key}/r`, kind: 'reverse' as const, ord: 1, front: back, back: front }] : []),
    ]);
    used.add(i);
  }
  if (fm.frontmatter?.view === 'mindmap' && fm.frontmatter['mindmap-cards'] !== false) mindmapCards(lines, masked, used, add);
  return cards.sort((a, b) => a.line - b.line || a.ord - b.ord);
}

type AddCards = (start: number, end: number, source: string, blockId: string | undefined, make: (key: string) => Omit<CardRecord, 'key' | 'notePath' | 'line' | 'endLine' | 'deck' | 'blockId' | 'provisional'>[]) => void;

const MIND_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;

/**
 * Mind maps (`view: mindmap`): every branch with children becomes a card that asks for them, with
 * the path from the root as context. Branches that are cards already (`::`, clozes) are left alone.
 */
function mindmapCards(lines: string[], masked: string[], used: Set<number>, add: AddCards): void {
  let root = '';
  const items: { line: number; indent: number; text: string; id?: string; parent: number }[] = [];
  const stack: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!masked[i]?.trim()) continue;
    const h = /^#\s+(.+?)\s*#*\s*$/.exec(masked[i]);
    if (h && !root) {
      root = stripBlockId(lines[i]).text.replace(/^#\s+/, '').trim();
      continue;
    }
    const m = MIND_ITEM.exec(masked[i].replace(/\t/g, '  '));
    if (!m) continue;
    const indent = m[1].length;
    while (stack.length && items[stack.at(-1)!].indent >= indent) stack.pop();
    const { text, id } = stripBlockId(lines[i]);
    const body = MIND_ITEM.exec(text.replace(/\t/g, '  '))?.[2].trim() ?? '';
    items.push({ line: i, indent, text: body, id, parent: stack.at(-1) ?? -1 });
    stack.push(items.length - 1);
  }
  items.forEach((item, k) => {
    const kids = items.filter((x) => x.parent === k);
    if (!kids.length || !item.text || used.has(item.line) || /::|\{\{c\d/.test(item.text)) return;
    const path: string[] = [];
    for (let p = item.parent; p >= 0; p = items[p].parent) path.unshift(items[p].text);
    if (root) path.unshift(root);
    const front = `${path.length ? `${path.join(' › ')} › ` : ''}**${item.text}**`;
    const back = kids.map((x) => `- ${x.text}`).join('\n');
    add(item.line, item.line, `${[...path, item.text].join('\n')}\n?\n${back}`, item.id, (key) => [{ id: key, kind: 'basic', ord: 0, front, back }]);
  });
}

/** Cards made by a card type from a note's fields (one note, one card per template or cloze). */
function templateNoteCards(text: string, notePath: string, deck: string, type: CardType, frontmatter: Record<string, unknown>): CardRecord[] {
  const fields = noteFields(text, type);
  const rawId = frontmatter['card-id'];
  const blockId = typeof rawId === 'string' && /^c-[a-z0-9]+$/i.test(rawId.trim()) ? rawId.trim() : undefined;
  const { key, provisional } = cardKey(notePath, blockId, `${type.name}\n${JSON.stringify(fields)}`);
  const tags = Array.isArray(frontmatter.tags) ? frontmatter.tags.map(String) : typeof frontmatter.tags === 'string' ? frontmatter.tags.split(/[,\s]+/).filter(Boolean) : [];
  return templateCards(type, fields).map((spec) => {
    const ctx = { fields, cloze: spec.cloze, card: { template: spec.template.name, type: type.name, deck, tags } };
    const front = stripHtml(renderTemplate(spec.template.front, { ...ctx, side: 'front' }));
    const back = stripHtml(renderTemplate(spec.template.back, { ...ctx, side: 'back', frontSide: '' }));
    const id = spec.cloze ? `${key}/c${spec.cloze}` : spec.ord ? `${key}/t${spec.ord}` : key;
    return {
      id,
      key,
      notePath,
      line: 0,
      endLine: 0,
      kind: 'template' as const,
      ord: spec.ord,
      front,
      back,
      deck,
      blockId,
      provisional,
      idAt: 'frontmatter' as const,
      template: { type: type.name, name: spec.template.name, ord: spec.ord, cloze: spec.cloze, fields },
    };
  });
}

/** Writes a stable id for a card where its kind keeps it. */
export function writeCardId(text: string, card: Pick<CardRecord, 'endLine' | 'idAt'>, id: string, setProps: (text: string, changes: Record<string, unknown>) => string): string {
  if (card.idAt === 'frontmatter') return setProps(text, { 'card-id': id });
  if (card.idAt === 'after') {
    const lines = text.split('\n');
    lines.splice(card.endLine + 1, 0, `^${id}`);
    return lines.join('\n');
  }
  return writeBlockId(text, card.endLine, id);
}

/** Adds ` ^id` to the end of line `line` (0-based) of `text`. */
export function writeBlockId(text: string, line: number, id: string): string {
  const lines = text.split('\n');
  if (line < 0 || line >= lines.length) return text;
  const cr = lines[line].endsWith('\r');
  const body = lines[line].replace(/\r$/, '').replace(/[ \t]+$/, '');
  lines[line] = `${body} ^${id}${cr ? '\r' : ''}`;
  return lines.join('\n');
}

/**
 * Adds card lines to a note: under a `## Flashcards` heading (made at the end if missing),
 * and tags the note `cards` so the cards are read.
 */
export function appendCards(note: string, lines: string[], tagged: boolean): string {
  let text = note.replace(/\s*$/, '');
  if (!tagged) {
    const fm = /^---\n([\s\S]*?)\n---(\n|$)/.exec(text);
    if (fm) {
      const body = fm[1];
      const inline = /^tags:\s*\[(.*)\]\s*$/m.exec(body);
      const list = /^tags:\s*$/m.exec(body);
      let next: string;
      if (inline) next = body.replace(inline[0], `tags: [${[inline[1].trim(), 'cards'].filter(Boolean).join(', ')}]`);
      else if (list) next = body.replace(list[0], 'tags:\n  - cards');
      else if (/^tags:\s*\S/m.test(body)) next = body.replace(/^tags:\s*(.+)$/m, (_m, v: string) => `tags: [${v.trim()}, cards]`);
      else next = `${body}\ntags: [cards]`;
      text = `---\n${next}\n---${text.slice(fm[0].length).startsWith('\n') ? '' : '\n'}${text.slice(fm[0].length)}`;
    } else {
      text = `---\ntags: [cards]\n---\n${text}`;
    }
  }
  const block = lines.join('\n');
  const heading = /^##\s+Flashcards\s*$/m.exec(text);
  if (heading) {
    // Insert at the end of that section: before the next heading of level 1–2, or at the end.
    const after = heading.index + heading[0].length;
    const rest = text.slice(after);
    const next = /\n#{1,2}\s/.exec(rest);
    const at = next ? after + next.index : text.length;
    const before = text.slice(0, at).replace(/\s*$/, '');
    return `${before}\n${block}\n${next ? `\n${text.slice(at).replace(/^\n+/, '')}` : ''}`.replace(/\n*$/, '\n');
  }
  return `${text}\n\n## Flashcards\n\n${block}\n`;
}
