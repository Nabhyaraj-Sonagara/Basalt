// Card types: a note with `cardtype: Name` keeps its fields in properties or `## Field` sections,
// and a card type (built in, or a note in `Card types/`) turns those fields into cards with
// templates. The template language is a small Mustache subset, written from Anki's manual:
//
//   {{Field}}            the field                  {{#Field}}…{{/Field}}  only if it has text
//   {{FrontSide}}        the question, on the back  {{^Field}}…{{/Field}}  only if it is empty
//   {{text:Field}}       without formatting         {{hint:Field}}         hidden until clicked
//   {{type:Field}}       type the answer            {{cloze:Field}}        cloze deletions
//   {{tts en_US:Field}}  read aloud                 {{Tags}} {{Deck}} {{Subdeck}} {{Card}} {{Type}} {{CardFlag}}
//   {{furigana:Field}}   readings over 漢字[かんじ]   {{kana:Field}} {{kanji:Field}}  only the reading / the base
//
// Isomorphic: the renderer turns each field's Markdown into HTML and then fills the template.
import { escapeHtml } from './markdown';
import { maskNonContent, splitFrontmatter } from './parse';
import { clozeNumbers, parseCloze, renderCloze } from './cards';

export const CARD_TYPES_FOLDER = 'Card types';

export interface CardTemplate {
  name: string;
  front: string;
  back: string;
}

export interface CardType {
  name: string;
  fields: string[];
  templates: CardTemplate[];
  css: string;
  /** One card per cloze number in the field `{{cloze:…}}` uses, instead of one per template. */
  cloze: boolean;
  /** The note that defines it; built-in types have none. */
  path?: string;
}

const ANSWER = '\n\n<hr id="answer">\n\n';

export const BUILTIN_CARD_TYPES: CardType[] = [
  { name: 'Basic', fields: ['Front', 'Back'], templates: [{ name: 'Card 1', front: '{{Front}}', back: `{{FrontSide}}${ANSWER}{{Back}}` }], css: '', cloze: false },
  {
    name: 'Basic (and reversed card)',
    fields: ['Front', 'Back'],
    templates: [
      { name: 'Card 1', front: '{{Front}}', back: `{{FrontSide}}${ANSWER}{{Back}}` },
      { name: 'Card 2', front: '{{Back}}', back: `{{FrontSide}}${ANSWER}{{Front}}` },
    ],
    css: '',
    cloze: false,
  },
  {
    name: 'Basic (optional reversed card)',
    fields: ['Front', 'Back', 'Add Reverse'],
    templates: [
      { name: 'Card 1', front: '{{Front}}', back: `{{FrontSide}}${ANSWER}{{Back}}` },
      { name: 'Card 2', front: '{{#Add Reverse}}{{Back}}{{/Add Reverse}}', back: `{{FrontSide}}${ANSWER}{{Front}}` },
    ],
    css: '',
    cloze: false,
  },
  {
    name: 'Basic (type in the answer)',
    fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', front: '{{Front}}\n\n{{type:Back}}', back: `{{Front}}${ANSWER}{{type:Back}}` }],
    css: '',
    cloze: false,
  },
  { name: 'Cloze', fields: ['Text', 'Back Extra'], templates: [{ name: 'Cloze', front: '{{cloze:Text}}', back: '{{cloze:Text}}\n\n{{Back Extra}}' }], css: '', cloze: true },
];

export function builtinCardType(name: string): CardType | undefined {
  const n = name.trim().toLowerCase();
  return BUILTIN_CARD_TYPES.find((t) => t.name.toLowerCase() === n);
}

/** The card type a `Card types/<Name>.md` path defines, or null. */
export function cardTypeNameOf(path: string): string | null {
  const m = new RegExp(`^${CARD_TYPES_FOLDER}/([^/]+)\\.md$`, 'i').exec(path);
  return m ? m[1] : null;
}

/** Level-2 sections of a note's body: heading text → content, in order. */
export function sections(text: string): { heading: string; body: string }[] {
  const fm = splitFrontmatter(text);
  const masked = maskNonContent(text, fm.bodyStart).split('\n');
  const lines = text.split('\n');
  const out: { heading: string; body: string }[] = [];
  let cur: { heading: string; from: number } | null = null;
  const close = (to: number) => {
    if (cur) out.push({ heading: cur.heading, body: lines.slice(cur.from, to).join('\n').trim() });
  };
  const start = text.slice(0, fm.bodyStart).split('\n').length - 1;
  for (let i = start; i < lines.length; i++) {
    const m = /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(masked[i] ?? '');
    if (!m) continue;
    close(i);
    cur = m[1].length === 2 ? { heading: lines[i].replace(/^##\s+/, '').replace(/\s*#*\s*$/, ''), from: i + 1 } : null;
  }
  close(lines.length);
  return out;
}

/** The first fenced code block's content in `body`, or the body itself. */
function codeOrText(body: string): string {
  const m = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\s*$/m.exec(body);
  return m ? m[2] : body;
}

/** Field names a template uses, in order of first use. */
export function templateFields(tmpl: string): string[] {
  const out: string[] = [];
  for (const m of tmpl.matchAll(/\{\{([#^/]?)([^}]+)\}\}/g)) {
    const name = m[2].split(':').pop()!.trim();
    if (!name || SPECIAL.has(name) || out.includes(name)) continue;
    out.push(name);
  }
  return out;
}

const SPECIAL = new Set(['FrontSide', 'Tags', 'Deck', 'Subdeck', 'Card', 'Type', 'CardFlag']);

/**
 * Reads a card type note:
 *
 *   ---
 *   fields: [Word, Meaning]        (optional; otherwise the fields the templates use)
 *   ---
 *   ## Front                       first card's question (a fenced block, or plain text)
 *   ## Back
 *   ## Recognition front           more cards: “<name> front” and “<name> back”
 *   ## Recognition back
 *   ## Styling                     CSS for every card of this type
 */
export function parseCardType(text: string, name: string, path?: string): CardType {
  const fm = splitFrontmatter(text).frontmatter ?? {};
  const byName = new Map<string, Partial<CardTemplate>>();
  let css = '';
  for (const s of sections(text)) {
    if (/^(styling|css|style)$/i.test(s.heading)) {
      css = codeOrText(s.body);
      continue;
    }
    const m = /^(.*?)\s*\b(front|back)$/i.exec(s.heading);
    if (!m) continue;
    const tname = m[1].replace(/[:\-–—]\s*$/, '').trim() || 'Card 1';
    const t = byName.get(tname) ?? { name: tname };
    t[m[2].toLowerCase() as 'front' | 'back'] = codeOrText(s.body);
    byName.set(tname, t);
  }
  const templates = [...byName.values()].filter((t) => t.front !== undefined).map((t) => ({ name: t.name!, front: t.front!, back: t.back ?? '{{FrontSide}}' }));
  const declared = Array.isArray(fm.fields) ? fm.fields.map(String) : typeof fm.fields === 'string' ? fm.fields.split(',').map((s) => s.trim()) : [];
  const fields = [...declared];
  for (const t of templates) for (const f of [...templateFields(t.front), ...templateFields(t.back)]) if (!fields.includes(f)) fields.push(f);
  const cloze = String(fm.kind ?? '').toLowerCase() === 'cloze' || templates.some((t) => /\{\{[^}]*cloze:/.test(t.front));
  return { name, fields, templates, css, cloze, path };
}

/** Writes a card type back as a note in the format `parseCardType` reads. */
export function serializeCardType(t: CardType): string {
  const parts = [`---\nfields: [${t.fields.map((f) => (/[,[\]:#]/.test(f) ? JSON.stringify(f) : f)).join(', ')}]\n${t.cloze ? 'kind: cloze\n' : ''}---\n`];
  t.templates.forEach((tm, i) => {
    const prefix = i === 0 && t.templates.length === 1 ? '' : `${tm.name} `;
    parts.push(`## ${prefix}${prefix ? 'front' : 'Front'}\n\n\`\`\`html\n${tm.front.trim()}\n\`\`\`\n`);
    parts.push(`## ${prefix}${prefix ? 'back' : 'Back'}\n\n\`\`\`html\n${tm.back.trim()}\n\`\`\`\n`);
  });
  if (t.css.trim()) parts.push(`## Styling\n\n\`\`\`css\n${t.css.trim()}\n\`\`\`\n`);
  return parts.join('\n');
}

/** A note's field values (Markdown): from properties, or `## Field` sections. Names match case-insensitively. */
export function noteFields(text: string, type: CardType): Record<string, string> {
  const fm = splitFrontmatter(text).frontmatter ?? {};
  const secs = sections(text);
  const out: Record<string, string> = {};
  for (const f of type.fields) {
    const lower = f.toLowerCase();
    const key = Object.keys(fm).find((k) => k.toLowerCase() === lower);
    const sec = secs.find((s) => s.heading.toLowerCase() === lower);
    const v = key !== undefined ? fm[key] : undefined;
    out[f] = v === undefined || v === null ? (sec?.body ?? '') : Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

// ---------- templates ----------

export interface CardTemplateContext {
  /** Field values, already HTML (or plain text for previews). */
  fields: Record<string, string>;
  side: 'front' | 'back';
  /** The rendered question, for {{FrontSide}}. */
  frontSide?: string;
  /** For cloze types, the cloze number this card shows. */
  cloze?: number;
  /** What was typed into {{type:…}}; on the back it is compared with the answer. */
  typed?: string;
  card?: { template?: string; type?: string; deck?: string; tags?: string[]; flag?: number };
}

const TAG = /\{\{([#^/])?\s*([^}]*?)\s*\}\}/g;

function lookup(fields: Record<string, string>, name: string): string | undefined {
  if (name in fields) return fields[name];
  const lower = name.toLowerCase();
  const k = Object.keys(fields).find((f) => f.toLowerCase() === lower);
  return k === undefined ? undefined : fields[k];
}

export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The text of cloze `n` in `text` (several deletions with the same number are joined). */
export function clozeAnswer(text: string, n: number): string {
  const out: string[] = [];
  type Node = ReturnType<typeof parseCloze>[number];
  const flat = (ns: Node[]): string => ns.map((x) => (typeof x === 'string' ? x : flat(x.children))).join('');
  const walk = (ns: Node[]) => {
    for (const x of ns) {
      if (typeof x === 'string') continue;
      if (x.nums.includes(n)) out.push(flat(x.children));
      else walk(x.children);
    }
  };
  walk(parseCloze(text));
  return out.join(', ');
}

/**
 * Fills a template. Field values are inserted as given (HTML), so callers render Markdown first.
 * Sections nest; filters apply right to left (`{{text:hint:F}}` hints first, then strips).
 */
export function renderTemplate(tmpl: string, ctx: CardTemplateContext): string {
  const special: Record<string, string> = {
    Tags: (ctx.card?.tags ?? []).join(' '),
    Deck: (ctx.card?.deck ?? '').replace(/\//g, '::'),
    Subdeck: (ctx.card?.deck ?? '').split('/').pop() ?? '',
    Card: ctx.card?.template ?? '',
    Type: ctx.card?.type ?? '',
    CardFlag: ctx.card?.flag ? `flag${ctx.card.flag}` : '',
    FrontSide: ctx.side === 'back' ? (ctx.frontSide ?? '') : '',
  };
  const value = (name: string) => special[name] ?? lookup(ctx.fields, name);

  // Sections first (innermost out), so the tags inside them are only filled when kept.
  let src = tmpl;
  for (let guard = 0; guard < 50; guard++) {
    const m = /\{\{([#^])\s*([^}]+?)\s*\}\}((?:(?!\{\{[#^])[\s\S])*?)\{\{\/\s*\2\s*\}\}/.exec(src);
    if (!m) break;
    const v = value(m[2]);
    const filled = v !== undefined && stripHtml(v).length > 0 || /<img|<audio|<video|\[sound:/i.test(v ?? '');
    const keep = m[1] === '#' ? filled : !filled;
    src = src.slice(0, m.index) + (keep ? m[3] : '') + src.slice(m.index + m[0].length);
  }

  return src.replace(TAG, (whole, mark: string | undefined, body: string) => {
    if (mark) return ''; // a stray section tag
    const parts = body.split(':');
    const field = parts.pop()!.trim();
    const filters = parts.map((p) => p.trim());
    // {{type:Field}}, {{type:nc:Field}}, {{type:cloze:Field}}
    if (filters[0] === 'type') return typeAnswer(field, filters.slice(1), ctx);
    let v = value(field);
    if (v === undefined) return field ? `<span class="template-error">No field called “${escapeHtml(field)}”</span>` : whole;
    for (const f of [...filters].reverse()) v = applyFilter(f, v, field, ctx);
    return v;
  });
}

function applyFilter(filter: string, v: string, field: string, ctx: CardTemplateContext): string {
  if (filter === 'text') return escapeHtml(stripHtml(v));
  if (filter === 'cloze') return ctx.cloze ? renderCloze(v, ctx.cloze, ctx.side) : v;
  if (filter === 'cloze-only') return ctx.cloze ? escapeHtml(clozeAnswer(v, ctx.cloze)) : '';
  if (filter === 'hint') {
    if (!stripHtml(v)) return '';
    return `<a class="hint" href="#" data-hint>Show ${escapeHtml(field)}</a><div class="hint-body" hidden>${v}</div>`;
  }
  if (filter.startsWith('tts')) {
    const [, lang = '', ...opts] = filter.split(/\s+/);
    const voices = opts.find((o) => o.startsWith('voices='))?.slice(7) ?? '';
    const speed = opts.find((o) => o.startsWith('speed='))?.slice(6) ?? '';
    const text = stripHtml(ctx.cloze && /\{\{c\d/.test(v) ? renderCloze(v, ctx.cloze, ctx.side).replace(/<span class="cloze">\[[^\]]*\]<\/span>/g, '…') : v);
    return `<span class="tts" data-lang="${escapeHtml(lang.replace('_', '-'))}" data-voices="${escapeHtml(voices)}" data-speed="${escapeHtml(speed)}" data-text="${escapeHtml(text)}"></span>`;
  }
  if (filter === 'furigana' || filter === 'kana' || filter === 'kanji') return ruby(v, filter);
  // Unknown filters leave the value alone.
  return v;
}

/**
 * Readings written as `base[reading]`: the base is the text right before the bracket, back to a
 * space (which is dropped) or a tag. `[sound:…]` is left alone.
 */
export function ruby(v: string, mode: 'furigana' | 'kana' | 'kanji'): string {
  return v.replace(/ ?([^ >[\]]+?)\[([^\]]+)\]/g, (all, base: string, reading: string) => {
    if (reading.startsWith('sound:')) return all;
    if (mode === 'kana') return reading;
    if (mode === 'kanji') return base;
    return `<ruby><rb>${base}</rb><rt>${reading}</rt></ruby>`;
  });
}

function typeAnswer(field: string, opts: string[], ctx: CardTemplateContext): string {
  const raw = lookup(ctx.fields, field);
  if (raw === undefined) return `<span class="template-error">No field called “${escapeHtml(field)}”</span>`;
  const correct = opts.includes('cloze') && ctx.cloze ? clozeAnswer(stripHtml(raw), ctx.cloze) : stripHtml(raw);
  if (ctx.side === 'front') return `<input class="type-answer-input" type="text" data-type-answer aria-label="Type the answer" autocomplete="off" spellcheck="false">`;
  return typeDiff(ctx.typed ?? '', correct, { ignoreAccents: opts.includes('nc') });
}

// ---------- type-in answers ----------

/** Removes accents and other combining marks (`{{type:nc:…}}`). */
export function stripCombining(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').normalize('NFC');
}

/**
 * Compares what was typed with the answer, character by character (longest common subsequence).
 * Typed characters that are right are `typeGood`, wrong ones `typeBad`; answer characters that
 * were left out are `typeMissed`.
 */
export function typeDiff(typed: string, correct: string, opts: { ignoreAccents?: boolean } = {}): string {
  const a = typed.trim();
  const b = correct.trim();
  const norm = (s: string) => (opts.ignoreAccents ? stripCombining(s) : s);
  const x = [...norm(a)];
  const y = [...norm(b)];
  const ax = [...a];
  const by = [...b];
  if (!a) return `<div class="type-answer"><span class="typeMissed">${escapeHtml(b)}</span></div>`;
  if (x.join('') === y.join('')) return `<div class="type-answer"><span class="typeGood">${escapeHtml(b)}</span></div>`;
  // LCS table.
  const n = x.length;
  const m = y.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const typedRuns: [string, string][] = [];
  const answerRuns: [string, string][] = [];
  const push = (runs: [string, string][], cls: string, ch: string) => {
    const last = runs[runs.length - 1];
    if (last && last[0] === cls) last[1] += ch;
    else runs.push([cls, ch]);
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      push(typedRuns, 'typeGood', ax[i] ?? x[i]);
      push(answerRuns, 'typeGood', by[j] ?? y[j]);
      i++;
      j++;
    } else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) {
      push(answerRuns, 'typeMissed', by[j] ?? y[j]);
      j++;
    } else {
      push(typedRuns, 'typeBad', ax[i] ?? x[i]);
      i++;
    }
  }
  const html = (runs: [string, string][]) => runs.map(([c, t]) => `<span class="${c}">${escapeHtml(t)}</span>`).join('');
  return `<div class="type-answer"><div class="type-typed" aria-label="You typed">${html(typedRuns)}</div><div class="type-arrow" aria-hidden="true">↓</div><div class="type-correct" aria-label="Answer">${html(answerRuns)}</div></div>`;
}

// ---------- cards from a card type ----------

export interface TemplateCardSpec {
  /** Template index, or the cloze number for cloze types. */
  ord: number;
  template: CardTemplate;
  cloze?: number;
}

/** Whether a rendered side has anything to show. */
export function isBlankHtml(html: string): boolean {
  return !stripHtml(html).replace(/\s+/g, '') && !/<(img|audio|video|svg|input)\b|\[sound:/i.test(html);
}

/**
 * The cards a note of this type makes: one per template whose question isn't blank (a template
 * that only shows empty fields makes no card), or one per cloze number for cloze types.
 */
export function templateCards(type: CardType, fields: Record<string, string>): TemplateCardSpec[] {
  if (type.cloze) {
    const tm = type.templates[0];
    if (!tm) return [];
    const used = [...tm.front.matchAll(/\{\{[^}]*cloze:\s*([^}]+?)\s*\}\}/g)].map((m) => m[1]);
    const nums = new Set<number>();
    for (const f of used) for (const n of clozeNumbers(lookup(fields, f) ?? '')) nums.add(n);
    return [...nums].sort((a, b) => a - b).map((n) => ({ ord: n, template: tm, cloze: n }));
  }
  const empty = Object.fromEntries(Object.keys(fields).map((k) => [k, '']));
  return type.templates.flatMap((tm, ord) => {
    const filled = renderTemplate(tm.front, { fields, side: 'front' });
    if (isBlankHtml(filled)) return [];
    // Only static text, no field had anything to add: no card.
    if (filled === renderTemplate(tm.front, { fields: empty, side: 'front' })) return [];
    return [{ ord, template: tm }];
  });
}

/**
 * Wraps a card type's CSS so it only reaches its own cards. `.card` (Anki's root class) and
 * `.nightMode` keep working.
 */
export function scopeCss(css: string): string {
  if (!css.trim()) return '';
  return `@scope (.card-frame) {\n${css.replace(/(^|[\s,{}])\.card(?![\w-])/g, '$1:scope')}\n}`;
}
