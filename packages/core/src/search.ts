import type { NoteMeta, SearchMatch, SearchResult } from './types';

/**
 * Search query language (compatible with the common Markdown-notes conventions):
 *   word  "exact phrase"  /regex/  -exclude  a OR b  (grouping)
 *   file:  path:  content:  tag:#t  line:(…)  block:(…)  section:(…)
 *   task:  task-todo:  task-done:  match-case:  ignore-case:
 *   [property]  [property:value]  [rating:>3]
 * Flashcard searches (cards browser and study sessions) also take:
 *   deck:  is:new|learn|review|due|suspended|buried|leech|marked  flag:N  card:basic|reverse|cloze|N
 *   rated:N[:1-4]  added:N  introduced:N  prop:ivl|due|reps|lapses|s|d|r|pos(>=|<=|>|<|=|!=)N
 */
export type QueryNode =
  | { t: 'term'; v: string; phrase?: boolean }
  | { t: 'regex'; re: RegExp }
  | { t: 'and'; items: QueryNode[] }
  | { t: 'or'; items: QueryNode[] }
  | { t: 'not'; item: QueryNode }
  | { t: 'op'; op: string; arg: QueryNode }
  | { t: 'prop'; name: string; value?: QueryNode; cmp?: { op: string; n: number } }
  | { t: 'all' };

const OPS = new Set([
  'file', 'path', 'content', 'tag', 'line', 'block', 'section', 'task', 'task-todo', 'task-done', 'match-case', 'ignore-case',
  ...['deck', 'is', 'flag', 'card', 'note', 'rated', 'added', 'introduced', 'edited', 'prop'],
]);

/** Operators that only apply to flashcards (they match nothing in note search). */
export const CARD_OPS = new Set(['deck', 'is', 'flag', 'card', 'note', 'rated', 'added', 'introduced', 'edited', 'prop']);

type Tok =
  | { k: 'word'; v: string }
  | { k: 'phrase'; v: string }
  | { k: 'regex'; v: RegExp }
  | { k: 'lp' }
  | { k: 'rp' }
  | { k: 'neg' }
  | { k: 'or' }
  | { k: 'op'; v: string }
  | { k: 'prop'; name: string; value?: string };

/** Longest /regex/ source the search accepts. */
export const MAX_REGEX_LENGTH = 256;

/**
 * Rejects regexes that can backtrack catastrophically. JavaScript regexes run
 * synchronously and cannot be interrupted, so a pattern like /(a+)+$/ from a
 * user or an MCP agent would hang the process. This is a conservative static
 * check: it refuses backreferences, and any repeated group (`*`, `+`, `{n,}`,
 * `{n,m}` with m > 1) whose body itself repeats or holds an alternation.
 */
export function isSafeRegex(source: string): boolean {
  if (source.length > MAX_REGEX_LENGTH) return false;
  // Each open group tracks whether its body repeats or alternates.
  const stack: { risky: boolean }[] = [{ risky: false }];
  // What the next quantifier would apply to: a closed group (and how risky its body was) or a single atom.
  let last: { group: boolean; risky: boolean } | null = null;
  let i = 0;
  const quantifierAt = (k: number): { len: number; repeats: boolean } | null => {
    const ch = source[k];
    if (ch === '*' || ch === '+') return { len: 1, repeats: true };
    if (ch === '?') return { len: 1, repeats: false };
    if (ch === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(k));
      if (!m) return null;
      const max = m[2] == null ? Number(m[1]) : m[3] === '' ? Infinity : Number(m[3]);
      return { len: m[0].length, repeats: max > 1 };
    }
    return null;
  };
  while (i < source.length) {
    const ch = source[i];
    const q = quantifierAt(i);
    if (q) {
      if (last && q.repeats) {
        if (last.group && last.risky) return false;
        stack[stack.length - 1].risky = true;
      }
      i += q.len;
      if (source[i] === '?') i++; // lazy modifier
      last = null;
      continue;
    }
    if (ch === '\\') {
      const next = source[i + 1] ?? '';
      if (/[1-9]/.test(next) || (next === 'k' && source[i + 2] === '<')) return false; // backreference
      i += 2;
      last = { group: false, risky: false };
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      if (source[j] === '^') j++;
      if (source[j] === ']') j++;
      while (j < source.length && source[j] !== ']') j += source[j] === '\\' ? 2 : 1;
      i = j + 1;
      last = { group: false, risky: false };
      continue;
    }
    if (ch === '(') {
      stack.push({ risky: false });
      i++;
      if (source[i] === '?') {
        // Skip the group prefix: (?: (?= (?! (?<= (?<! (?<name>
        const m = /^\?(?::|=|!|<=|<!|<[A-Za-z_$][\w$]*>)/.exec(source.slice(i));
        if (m) i += m[0].length;
      }
      last = null;
      continue;
    }
    if (ch === ')') {
      const frame = stack.length > 1 ? stack.pop()! : { risky: false };
      // A risky body makes the enclosing group risky too, even if this group is not repeated.
      if (frame.risky) stack[stack.length - 1].risky = true;
      last = { group: true, risky: frame.risky };
      i++;
      continue;
    }
    if (ch === '|') {
      stack[stack.length - 1].risky = true;
      last = null;
      i++;
      continue;
    }
    last = { group: false, risky: false };
    i++;
  }
  return true;
}

function tokenize(q: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < q.length) {
    const c = q[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '(') {
      toks.push({ k: 'lp' });
      i++;
      continue;
    }
    if (c === ')') {
      toks.push({ k: 'rp' });
      i++;
      continue;
    }
    if (c === '-') {
      // A lone '-' (followed by whitespace or the end) is an exclusion still
      // being typed: drop it instead of searching for a literal '-'.
      if (i + 1 >= q.length || /\s/.test(q[i + 1])) {
        i++;
        continue;
      }
      toks.push({ k: 'neg' });
      i++;
      continue;
    }
    if (c === '"') {
      const end = q.indexOf('"', i + 1);
      const v = end < 0 ? q.slice(i + 1) : q.slice(i + 1, end);
      toks.push({ k: 'phrase', v });
      i = end < 0 ? q.length : end + 1;
      continue;
    }
    if (c === '/') {
      let j = i + 1;
      while (j < q.length && q[j] !== '/') j += q[j] === '\\' ? 2 : 1;
      if (j < q.length) {
        const flags = /^[a-z]*/.exec(q.slice(j + 1))?.[0] ?? '';
        const source = q.slice(i + 1, j);
        if (!isSafeRegex(source)) {
          // A pattern that could backtrack catastrophically is searched as literal text instead.
          toks.push({ k: 'word', v: q.slice(i, j + 1 + flags.length) });
          i = j + 1 + flags.length;
          continue;
        }
        try {
          toks.push({ k: 'regex', v: new RegExp(source, flags.includes('i') ? 'i' : '') });
          i = j + 1 + flags.length;
          continue;
        } catch {
          /* fall through: treat as a word */
        }
      }
    }
    if (c === '[') {
      const end = q.indexOf(']', i + 1);
      if (end > 0) {
        const inner = q.slice(i + 1, end);
        const colon = inner.indexOf(':');
        toks.push(colon < 0 ? { k: 'prop', name: inner.trim() } : { k: 'prop', name: inner.slice(0, colon).trim(), value: inner.slice(colon + 1).trim() });
        i = end + 1;
        continue;
      }
    }
    let j = i;
    while (j < q.length && !/[\s()"]/.test(q[j])) {
      if (q[j] === ':' && OPS.has(q.slice(i, j).toLowerCase())) break;
      j++;
    }
    const word = q.slice(i, j);
    if (q[j] === ':' && OPS.has(word.toLowerCase())) {
      toks.push({ k: 'op', v: word.toLowerCase() });
      i = j + 1;
      continue;
    }
    if (word === 'OR') toks.push({ k: 'or' });
    else toks.push({ k: 'word', v: word });
    i = j;
  }
  return toks;
}

export function parseQuery(q: string): QueryNode {
  const toks = tokenize(q);
  let p = 0;
  const peek = () => toks[p];

  /** True when the next token cannot start an operand (end, ')' or OR). */
  const atBoundary = () => p >= toks.length || peek().k === 'rp' || peek().k === 'or';

  function parseOr(): QueryNode {
    // An empty side of OR ("foo OR", "OR foo", "foo OR OR bar") is a term still
    // being typed, so it is skipped rather than treated as match-all.
    const items: QueryNode[] = [];
    const first = parseAnd();
    if (first) items.push(first);
    while (peek()?.k === 'or') {
      p++;
      const next = parseAnd();
      if (next) items.push(next);
    }
    if (!items.length) return { t: 'all' };
    return items.length === 1 ? items[0] : { t: 'or', items };
  }
  function parseAnd(): QueryNode | null {
    const items: QueryNode[] = [];
    while (!atBoundary()) {
      const n = parseUnary();
      if (n) items.push(n);
    }
    if (!items.length) return null;
    return items.length === 1 ? items[0] : { t: 'and', items };
  }
  function parseUnary(): QueryNode | null {
    if (peek()?.k === 'neg') {
      p++;
      // A '-' with nothing to exclude ("(foo -)", "-OR") is ignored.
      if (atBoundary()) return null;
      const item = parseUnary();
      return item ? { t: 'not', item } : null;
    }
    return parsePrimary();
  }
  function parsePrimary(): QueryNode {
    const tok = toks[p++];
    switch (tok.k) {
      case 'lp': {
        const n = parseOr();
        if (peek()?.k === 'rp') p++;
        return n;
      }
      case 'word':
        return { t: 'term', v: tok.v };
      case 'phrase':
        return { t: 'term', v: tok.v, phrase: true };
      case 'regex':
        return { t: 'regex', re: tok.v };
      case 'op': {
        if (atBoundary()) return { t: 'op', op: tok.v, arg: { t: 'all' } };
        return { t: 'op', op: tok.v, arg: parsePrimary() };
      }
      case 'prop': {
        if (tok.value == null || tok.value === '') return { t: 'prop', name: tok.name };
        const cmp = /^(>=|<=|>|<|=)\s*(-?\d+(?:\.\d+)?)$/.exec(tok.value);
        if (cmp) return { t: 'prop', name: tok.name, cmp: { op: cmp[1], n: Number(cmp[2]) } };
        return { t: 'prop', name: tok.name, value: parseQuery(tok.value) };
      }
      default:
        return { t: 'all' };
    }
  }
  return parseOr();
}

export interface SearchDoc {
  path: string;
  title: string;
  text: string;
  meta: NoteMeta;
  /** Set when the document is a flashcard; enables the card operators. */
  card?: CardSearchFields;
}

/** What card operators look at. Times are epoch ms; intervals in days. */
export interface CardSearchFields {
  deck: string;
  kind: 'basic' | 'reverse' | 'cloze' | 'template' | 'occlusion';
  ord: number;
  /** Card type and template name, for cards a card type makes. */
  type?: string;
  template?: string;
  /** When the card's note last changed (epoch ms). */
  edited?: number;
  state: 'new' | 'learning' | 'review' | 'relearning';
  due: number | null;
  ivl: number;
  reps: number;
  lapses: number;
  s: number | null;
  d: number | null;
  r: number | null;
  pos: number | null;
  flag: number;
  suspended: boolean;
  buried: boolean;
  leech: boolean;
  added: number;
  introduced: number | null;
  answers: { t: number; r: number }[];
  now: number;
  dayStartHour: number;
}

interface Ctx {
  doc: SearchDoc;
  scope: string;
  cs: boolean;
  /** When true, plain terms may also match the file name. */
  top: boolean;
}

function includes(hay: string, needle: string, cs: boolean): boolean {
  return cs ? hay.includes(needle) : hay.toLowerCase().includes(needle.toLowerCase());
}

function evalNode(n: QueryNode, c: Ctx): boolean {
  switch (n.t) {
    case 'all':
      return true;
    case 'term':
      return includes(c.scope, n.v, c.cs) || (c.top && includes(c.doc.path, n.v, c.cs));
    case 'regex':
      return n.re.test(c.scope);
    case 'and':
      return n.items.every((i) => evalNode(i, c));
    case 'or':
      return n.items.some((i) => evalNode(i, c));
    case 'not':
      return !evalNode(n.item, c);
    case 'prop':
      return evalProp(n, c);
    case 'op':
      return evalOp(n.op, n.arg, c);
  }
}

function evalProp(n: Extract<QueryNode, { t: 'prop' }>, c: Ctx): boolean {
  const fm = c.doc.meta.frontmatter;
  const key = Object.keys(fm).find((k) => k.toLowerCase() === n.name.toLowerCase());
  if (key == null) return false;
  const v = fm[key];
  if (n.cmp) {
    const num = Number(v);
    if (Number.isNaN(num)) return false;
    const { op, n: x } = n.cmp;
    return op === '>' ? num > x : op === '<' ? num < x : op === '>=' ? num >= x : op === '<=' ? num <= x : num === x;
  }
  if (!n.value) return true;
  const values = Array.isArray(v) ? v.map(String) : [v == null ? 'null' : String(v)];
  return values.some((s) => evalNode(n.value!, { ...c, scope: s, top: false }));
}

function evalOp(op: string, arg: QueryNode, c: Ctx): boolean {
  const sub = (scope: string, extra: Partial<Ctx> = {}) => evalNode(arg, { ...c, scope, top: false, ...extra });
  const { doc } = c;
  switch (op) {
    case 'file':
      return sub(doc.path.slice(doc.path.lastIndexOf('/') + 1));
    case 'path':
      return sub(doc.path);
    case 'content':
      return sub(doc.text);
    case 'match-case':
      return evalNode(arg, { ...c, cs: true });
    case 'ignore-case':
      return evalNode(arg, { ...c, cs: false });
    case 'tag': {
      const want = (arg.t === 'term' ? arg.v : '').replace(/^#/, '').toLowerCase();
      if (!want) return doc.meta.tags.length > 0;
      return doc.meta.tags.some((t) => {
        const lt = t.toLowerCase();
        return lt === want || lt.startsWith(want + '/');
      });
    }
    case 'line':
      return doc.text.split('\n').some((l) => sub(l));
    case 'block':
      return doc.text.split(/\n\s*\n/).some((b) => sub(b));
    case 'section': {
      const lines = doc.text.split('\n');
      return doc.meta.sections.some((s) => sub(lines.slice(s.startLine, s.endLine + 1).join('\n')));
    }
    case 'task':
      return doc.meta.tasks.some((t) => sub(t.text));
    case 'task-todo':
      return doc.meta.tasks.some((t) => !t.done && t.status !== '-' && sub(t.text));
    case 'task-done':
      return doc.meta.tasks.some((t) => t.done && sub(t.text));
    default:
      return doc.card ? evalCardOp(op, arg.t === 'term' ? arg.v : '', doc.card, doc.meta.tags) : false;
  }
}

/** Start of the study day `offset` days from the one containing `now` (0 = today, 1 = tomorrow). */
function studyDay(c: CardSearchFields, offset: number): number {
  const d = new Date(c.now);
  d.setHours(c.dayStartHour, 0, 0, 0);
  if (d.getTime() > c.now) d.setDate(d.getDate() - 1);
  d.setDate(d.getDate() + offset);
  return d.getTime();
}
/** Start of the window "in the last n days", where 1 means today. */
const daysAgo = (c: CardSearchFields, n: number) => studyDay(c, 1 - Math.max(1, n));

function cmpNum(x: number, op: string, y: number): boolean {
  switch (op) {
    case '>':
      return x > y;
    case '<':
      return x < y;
    case '>=':
      return x >= y;
    case '<=':
      return x <= y;
    case '!=':
      return x !== y;
    default:
      return Math.abs(x - y) < 1e-9;
  }
}

function evalCardOp(op: string, v: string, c: CardSearchFields, tags: string[]): boolean {
  const val = v.trim().toLowerCase();
  switch (op) {
    case 'deck': {
      if (!val) return true;
      const want = val.split(/::|\//).map((x) => x.trim()).filter(Boolean).join('/');
      const re = new RegExp(`^${want.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}(/|$)`, 'i');
      return re.test(c.deck);
    }
    case 'is': {
      const tomorrow = studyDay(c, 1);
      switch (val) {
        case 'new':
          return c.state === 'new';
        case 'learn':
          return c.state === 'learning' || c.state === 'relearning';
        case 'review':
          return c.state === 'review' || c.state === 'relearning';
        case 'due':
          return c.state !== 'new' && c.due != null && c.due < tomorrow && !c.suspended && !c.buried;
        case 'suspended':
          return c.suspended;
        case 'buried':
          return c.buried;
        case 'leech':
          return c.leech;
        case 'marked':
          return tags.some((t) => t.toLowerCase() === 'marked');
        case 'flagged':
          return c.flag > 0;
        default:
          return false;
      }
    }
    case 'flag':
      return c.flag === Number(val);
    case 'card':
      if (/^\d+$/.test(val)) return (c.kind === 'cloze' || c.kind === 'occlusion' ? c.ord : c.ord + 1) === Number(val);
      return c.kind === val || globMatch(val, c.template ?? '');
    case 'note':
      // The card type: Basic, Basic (and reversed card), Cloze, or a type from Card types/.
      if (c.type) return globMatch(val, c.type);
      return globMatch(val, c.kind === 'reverse' ? 'Basic (and reversed card)' : c.kind === 'cloze' ? 'Cloze' : c.kind === 'occlusion' ? 'Image Occlusion' : 'Basic');
    case 'edited':
      return c.edited !== undefined && c.edited >= daysAgo(c, Number(val) || 1);
    case 'rated': {
      const [days, r] = val.split(':');
      const since = daysAgo(c, Number(days) || 1);
      return c.answers.some((a) => a.t >= since && (!r || a.r === Number(r)));
    }
    case 'added':
      return c.added >= daysAgo(c, Number(val) || 1);
    case 'introduced':
      return c.introduced != null && c.introduced >= daysAgo(c, Number(val) || 1);
    case 'prop': {
      const m = /^(ivl|due|reps|lapses|s|d|r|pos)\s*(>=|<=|!=|>|<|=)\s*(-?\d+(?:\.\d+)?)$/.exec(val);
      if (!m) return false;
      const [, name, cmp, numText] = m;
      const n = Number(numText);
      let x: number | null;
      switch (name) {
        case 'due':
          // Days from today: 0 = due today, negative = overdue.
          x = c.due == null || c.state === 'new' ? null : Math.floor((c.due - studyDay(c, 0)) / 86400000);
          break;
        case 'ivl':
          x = c.state === 'new' ? null : c.ivl;
          break;
        default:
          x = (c as unknown as Record<string, number | null>)[name];
      }
      return x != null && cmpNum(x, cmp, n);
    }
    default:
      return false;
  }
}

/** Positive literal terms and regexes, used for highlighting matched lines. */
function highlighters(n: QueryNode, neg = false, out: { s?: string; re?: RegExp }[] = []): { s?: string; re?: RegExp }[] {
  switch (n.t) {
    case 'term':
      if (!neg && n.v) out.push({ s: n.v });
      break;
    case 'regex':
      if (!neg) out.push({ re: n.re });
      break;
    case 'and':
    case 'or':
      n.items.forEach((i) => highlighters(i, neg, out));
      break;
    case 'not':
      highlighters(n.item, !neg, out);
      break;
    case 'op':
      if (!['file', 'path', 'tag'].includes(n.op)) highlighters(n.arg, neg, out);
      break;
  }
  return out;
}

function lineMatches(text: string, hl: { s?: string; re?: RegExp }[], limit: number): SearchMatch[] {
  if (!hl.length) return [];
  const out: SearchMatch[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && out.length < limit; i++) {
    const line = lines[i];
    const ranges: [number, number][] = [];
    const lower = line.toLowerCase();
    for (const h of hl) {
      if (h.s) {
        const needle = h.s.toLowerCase();
        for (let from = 0, at; (at = lower.indexOf(needle, from)) >= 0; from = at + needle.length) ranges.push([at, at + needle.length]);
      } else if (h.re) {
        const g = new RegExp(h.re.source, h.re.flags.includes('g') ? h.re.flags : h.re.flags + 'g');
        for (let m; (m = g.exec(line)) && m[0].length; ) ranges.push([m.index, m.index + m[0].length]);
      }
    }
    if (ranges.length) out.push({ line: i, text: line, ranges: ranges.sort((a, b) => a[0] - b[0]) });
  }
  return out;
}

/** True when the document matches a parsed query. */
export function matchesQuery(doc: SearchDoc, ast: QueryNode): boolean {
  return evalNode(ast, { doc, scope: doc.text, cs: false, top: true });
}

export interface SearchOptions {
  limit?: number;
  matchesPerFile?: number;
}

export function search(docs: Iterable<SearchDoc>, query: string, opts: SearchOptions = {}): SearchResult[] {
  const q = query.trim();
  if (!q) return [];
  const ast = parseQuery(q);
  // Nothing usable left after dropping incomplete terms (e.g. "-" or "OR").
  if (ast.t === 'all') return [];
  const hl = highlighters(ast);
  const results: SearchResult[] = [];
  for (const doc of docs) {
    if (!evalNode(ast, { doc, scope: doc.text, cs: false, top: true })) continue;
    const matches = lineMatches(doc.text, hl, opts.matchesPerFile ?? 20);
    const titleHit = hl.some((h) => (h.s ? doc.title.toLowerCase().includes(h.s.toLowerCase()) : h.re?.test(doc.title)));
    const score = matches.reduce((s, m) => s + m.ranges.length, 0) + (titleHit ? 10 : 0);
    results.push({ path: doc.path, title: doc.title, score, matches });
  }
  results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return opts.limit ? results.slice(0, opts.limit) : results;
}

/** Case-insensitive match with `*` wildcards and `_` for spaces. */
function globMatch(pattern: string, text: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/_/g, '[ _]')}$`, 'i');
  return re.test(text);
}
