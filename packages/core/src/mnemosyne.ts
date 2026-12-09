// Mnemosyne import. Node and browser.
//
// Reads Mnemosyne 2 card files (`.cards`: a zip of `cards.xml` and media) and Mnemosyne 1 XML
// exports, and turns them into the same collection shape as an Anki package, so the Anki
// importer writes the notes, media and history. Written from a description of the formats (the
// element and attribute names, and what they mean); no Mnemosyne code is used.
//
//   .cards  <openSM2sync> of <log type=…> entries: 10 tag, 22 card type, 13 media file,
//           16 fact (its fields are child elements), 6 card (card_t, fact, fact_v, tags, gr, e,
//           l_rp and n_rp as Unix seconds, ac_rp, rt_rp, lps).
//   .xml    <mnemosyne core_version="1" time_of_start=…> of <item> with <Q>, <A>, <cat>, where
//           l_rp and n_rp count days from time_of_start. `id.inv` is the reverse of `id`.
import { strFromU8, unzipSync } from 'fflate';
import type { AnkiCard, AnkiCollection, AnkiModel, AnkiNote } from './anki';
import { hashText } from './cards';

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e.toLowerCase()] ?? all),
  );

/** A small XML reader for well-formed files: elements, attributes, text, CDATA; no DTDs. */
export function parseXml(text: string): XmlNode {
  const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[1] != null) top.text += m[1];
    else if (m[2]) {
      if (stack.length > 1) stack.pop();
    } else if (m[3]) {
      const attrs: Record<string, string> = {};
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[2] ?? a[3] ?? '');
      const node: XmlNode = { name: m[3], attrs, children: [], text: '' };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] != null) top.text += decode(m[6]);
  }
  return root;
}

const child = (n: XmlNode, name: string) => n.children.find((c) => c.name === name);
const num = (v: string | undefined, d: number) => {
  const x = Number(v);
  return v != null && v !== '' && Number.isFinite(x) ? x : d;
};

/** A stable positive id from a string (two 26-bit halves, so it stays a safe integer). */
function numericId(s: string): number {
  const a = parseInt(hashText(s), 36) & 0x3ffffff;
  const b = parseInt(hashText(`${s}\u0001`), 36) & 0x3ffffff;
  return a * 0x4000000 + b + 1;
}

const MODELS: Record<'basic' | 'reversed' | 'cloze' | 'vocab', AnkiModel> = {
  basic: { id: 'm-basic', name: 'Basic', type: 0, fields: ['Front', 'Back'], templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}' }], css: '', sortf: 0 },
  reversed: {
    id: 'm-reversed',
    name: 'Basic (and reversed card)',
    type: 0,
    fields: ['Front', 'Back'],
    templates: [
      { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}' },
      { name: 'Card 2', qfmt: '{{Back}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}' },
    ],
    css: '',
    sortf: 0,
  },
  cloze: { id: 'm-cloze', name: 'Cloze', type: 1, fields: ['Text', 'Back Extra'], templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>\n{{Back Extra}}' }], css: '', sortf: 0 },
  vocab: {
    id: 'm-vocab',
    name: 'Vocabulary (Mnemosyne)',
    type: 0,
    fields: ['Word', 'Pronunciation', 'Meaning', 'Notes'],
    templates: [
      { name: 'Recognition', qfmt: '{{Word}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Pronunciation}}<br>{{Meaning}}{{#Notes}}<br>{{Notes}}{{/Notes}}' },
      { name: 'Production', qfmt: '{{Meaning}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Word}}<br>{{Pronunciation}}{{#Notes}}<br>{{Notes}}{{/Notes}}' },
    ],
    css: '',
    sortf: 0,
  },
};

/** Mnemosyne's `<audio src=x>` becomes Anki's `[sound:x]`; pictures stay `<img>`. */
const mediaRefs = (html: string) => html.replace(/<audio\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>(?:\s*<\/audio>)?/gi, '[sound:$1]');

/** `[hidden]` in a Mnemosyne cloze becomes `{{c1::hidden}}`, numbering each in turn. */
const clozeOf = (text: string) => {
  let n = 0;
  return text.replace(/\[([^\]\n]+)\]/g, (_, inner: string) => `{{c${++n}::${inner}}}`);
};

interface Scheduling {
  /** Grade, -1 (unseen) to 5. */
  grade: number;
  /** Epoch ms, or 0. */
  last: number;
  next: number;
  reps: number;
  lapses: number;
}

const DEFAULT_DECK = 'Mnemosyne';

function card(nid: number, ord: number, s: Scheduling | null, seq: number): AnkiCard {
  const seen = !!s && s.grade >= 0 && s.last > 0 && s.next > s.last;
  return {
    id: numericId(`${nid}:${ord}`),
    nid,
    did: DEFAULT_DECK,
    ord,
    type: seen ? 2 : 0,
    queue: seen ? 2 : 0,
    due: seen ? 0 : seq,
    ivl: seen ? Math.max(1, Math.round((s!.next - s!.last) / 86400000)) : 0,
    reps: s?.reps ?? 0,
    lapses: s?.lapses ?? 0,
    flags: 0,
    ...(seen ? { dueAt: s!.next, lastAt: s!.last } : {}),
  };
}

function collection(notes: AnkiNote[], cards: AnkiCard[], media: Map<string, Uint8Array>, crt: number): AnkiCollection {
  const used = new Set(notes.map((n) => n.mid));
  return {
    crt,
    schedVer: 2,
    models: new Map(Object.values(MODELS).filter((m) => used.has(m.id)).map((m) => [m.id, m])),
    decks: new Map([[DEFAULT_DECK, DEFAULT_DECK]]),
    notes,
    cards,
    revlog: [],
    media,
  };
}

const tagName = (t: string) =>
  t
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_/:-]/gu, '');

/** Reads a Mnemosyne 2 `.cards` file. */
export function readMnemosyneCards(data: Uint8Array): AnkiCollection {
  const files = unzipSync(data);
  const xml = files['cards.xml'];
  if (!xml) throw new Error('This isn’t a Mnemosyne cards file: it has no cards.xml.');
  const root = parseXml(strFromU8(xml));
  const top = child(root, 'openSM2sync');
  if (!top) throw new Error('This isn’t a Mnemosyne cards file.');
  const tags = new Map<string, string>();
  const facts = new Map<string, Record<string, string>>();
  const cards: { type: string; fact: string; view: string; tags: string[]; extra: string; s: Scheduling }[] = [];
  const mediaNames: string[] = [];
  for (const log of top.children.filter((c) => c.name === 'log')) {
    const a = log.attrs;
    switch (a.type) {
      case '10':
        tags.set(a.o_id, child(log, 'name')?.text ?? '');
        break;
      case '13': {
        const f = child(log, 'fname')?.text;
        if (f) mediaNames.push(f);
        break;
      }
      case '16': {
        const fields: Record<string, string> = {};
        for (const c of log.children) fields[c.name.replace(/^___/, '')] = c.text;
        facts.set(a.o_id, fields);
        break;
      }
      case '6':
        cards.push({
          type: a.card_t ?? '1',
          fact: a.fact ?? '',
          view: a.fact_v ?? '',
          tags: (a.tags ?? '').split(',').filter(Boolean),
          extra: child(log, 'extra')?.text ?? '',
          s: {
            grade: num(a.gr, -1),
            last: num(a.l_rp, -1) > 0 ? num(a.l_rp, 0) * 1000 : 0,
            next: num(a.n_rp, -1) > 0 ? num(a.n_rp, 0) * 1000 : 0,
            reps: num(a.ac_rp, 0) + num(a.rt_rp, 0),
            lapses: num(a.lps, 0),
          },
        });
        break;
    }
  }
  const byFact = new Map<string, typeof cards>();
  for (const c of cards) byFact.set(c.fact, [...(byFact.get(c.fact) ?? []), c]);
  const notes: AnkiNote[] = [];
  const out: AnkiCard[] = [];
  let seq = 0;
  for (const [factId, list] of byFact) {
    const f = facts.get(factId);
    if (!f) continue;
    // Cloned card types are named `<base>::<name>`; they keep their base's fields.
    const base = list[0].type.split('::')[0];
    const nid = numericId(`mnemosyne:${factId}`);
    const noteTags = [...new Set(list.flatMap((c) => c.tags.map((t) => tags.get(t) ?? '')).filter((t) => t && t !== '__UNTAGGED__').map(tagName).filter(Boolean))];
    let model: AnkiModel;
    let fields: string[];
    let ordOf: (c: (typeof cards)[number], i: number) => number;
    if (base === '5' || (f.text != null && f.f == null)) {
      model = MODELS.cloze;
      fields = [clozeOf(mediaRefs(f.text ?? '')), ''];
      ordOf = (c, i) => {
        const m = /['"]index['"]\s*:\s*(\d+)/.exec(c.extra);
        return m ? Number(m[1]) : i;
      };
    } else if (base === '3') {
      model = MODELS.vocab;
      fields = [f.f ?? '', f.p_1 ?? '', f.m_1 ?? '', f.n ?? ''].map(mediaRefs);
      ordOf = (c, i) => (c.view.endsWith('.2') ? 1 : c.view.endsWith('.1') ? 0 : i);
    } else {
      const both = base === '2' || list.length > 1;
      model = both ? MODELS.reversed : MODELS.basic;
      // Unknown card types: their first two fields.
      const keys = Object.keys(f);
      fields = [f.f ?? f[keys[0]] ?? '', f.b ?? f[keys[1]] ?? ''].map(mediaRefs);
      ordOf = (c, i) => (c.view.endsWith('.2') ? 1 : c.view.endsWith('.1') ? 0 : i);
    }
    notes.push({ id: nid, guid: `mnemosyne:${factId}`, mid: model.id, tags: noteTags, fields });
    const seen = new Set<number>();
    list.forEach((c, i) => {
      const ord = ordOf(c, i);
      if (seen.has(ord)) return;
      seen.add(ord);
      out.push(card(nid, ord, c.s, seq++));
    });
  }
  const media = new Map<string, Uint8Array>();
  for (const name of mediaNames) {
    const bytes = files[name];
    if (bytes) media.set(name.split('/').pop()!, bytes);
  }
  for (const n of notes) for (let i = 0; i < n.fields.length; i++) n.fields[i] = n.fields[i].replace(/(src\s*=\s*["'])([^"']+)(["'])/gi, (_, a, p: string, b) => `${a}${p.split('/').pop()}${b}`);
  return collection(notes, out, media, 0);
}

/** Reads a Mnemosyne 1 XML export. */
export function readMnemosyneXml(text: string): AnkiCollection {
  const root = child(parseXml(text), 'mnemosyne');
  if (!root || (root.attrs.core_version ?? '1') !== '1') throw new Error('This isn’t a Mnemosyne XML export.');
  const start = num(root.attrs.time_of_start, 0);
  const items = root.children.filter((c) => c.name === 'item');
  const byId = new Map(items.map((i) => [i.attrs.id ?? '', i]));
  const notes: AnkiNote[] = [];
  const cards: AnkiCard[] = [];
  let seq = 0;
  const sched = (item: XmlNode): Scheduling => {
    const a = item.attrs;
    const grade = num(a.gr, 0);
    const acq = num(a.ac_rp, 0);
    const ret = num(a.rt_rp, 0);
    const unseen = a.u != null ? a.u === '1' || a.u.toLowerCase() === 'true' : acq <= 1 && ret === 0 && grade === 0;
    const at = (days: string | undefined) => (start ? (start + num(days, 0) * 86400) * 1000 : 0);
    return unseen ? { grade: -1, last: 0, next: 0, reps: 0, lapses: 0 } : { grade, last: at(a.l_rp), next: at(a.n_rp), reps: acq + ret, lapses: num(a.lps, 0) };
  };
  for (const item of items) {
    const id = item.attrs.id ?? `item-${seq}`;
    if (/\.(inv|tr\.1)$/.test(id)) continue;
    const q = mediaRefs(child(item, 'Q')?.text ?? '');
    const ans = mediaRefs(child(item, 'A')?.text ?? '');
    const cat = child(item, 'cat')?.text ?? '';
    const tags = cat && cat !== '<default>' ? [tagName(cat)].filter(Boolean) : [];
    const nid = numericId(`mnemosyne1:${id}`);
    const inv = byId.get(`${id}.inv`);
    const tr = byId.get(`${id}.tr.1`);
    if (tr) {
      const [pron, ...rest] = ans.split('\n');
      notes.push({ id: nid, guid: `mnemosyne1:${id}`, mid: MODELS.vocab.id, tags, fields: [q, rest.length ? pron : '', rest.length ? rest.join('<br>') : pron, ''] });
      cards.push(card(nid, 0, sched(item), seq++), card(nid, 1, sched(tr), seq++));
    } else {
      notes.push({ id: nid, guid: `mnemosyne1:${id}`, mid: inv ? MODELS.reversed.id : MODELS.basic.id, tags, fields: [q.replace(/\n/g, '<br>'), ans.replace(/\n/g, '<br>')] });
      cards.push(card(nid, 0, sched(item), seq++));
      if (inv) cards.push(card(nid, 1, sched(inv), seq++));
    }
  }
  return collection(notes, cards, new Map(), start);
}

/** Either Mnemosyne format, by its content. */
export function readMnemosyne(data: Uint8Array): AnkiCollection {
  if (data[0] === 0x50 && data[1] === 0x4b) return readMnemosyneCards(data);
  return readMnemosyneXml(strFromU8(data));
}
