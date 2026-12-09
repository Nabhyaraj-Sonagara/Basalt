import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importAnkiFile, planAnkiImport } from '../src/anki';
import { Hive } from '../src/hive';
import { parseXml, readMnemosyneCards, readMnemosyneXml } from '../src/mnemosyne';
import { ReviewStore } from '../src/review-store';

const T0 = new Date(2026, 0, 5, 9).getTime();
const DAY = 86400000;
const sec = (ms: number) => Math.round(ms / 1000);

function cardsFile(): Uint8Array {
  const last = sec(T0 - 5 * DAY);
  const next = sec(T0 + 10 * DAY);
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<openSM2sync number_of_entries="9">
<log type="10" o_id="t1"><name>Geography::Capitals</name></log>
<log type="10" o_id="t2"><name>__UNTAGGED__</name></log>
<log type="13"><fname>maps/france.png</fname></log>
<log type="16" o_id="f1"><f>Capital of France?</f><b>Paris &amp; more &lt;img src="maps/france.png"&gt;</b></log>
<log type="16" o_id="f2"><f>chat</f><b>cat</b></log>
<log type="16" o_id="f3"><text>The [Seine] flows through [Paris].</text></log>
<log type="6" o_id="c1" card_t="1" fact="f1" fact_v="1.1" tags="t1" gr="4" e="2.5" ac_rp="1" rt_rp="3" lps="1" ac_rp_l="0" rt_rp_l="2" l_rp="${last}" n_rp="${next}"/>
<log type="6" o_id="c2" card_t="2" fact="f2" fact_v="2.1" tags="t2" gr="-1" e="2.5" ac_rp="0" rt_rp="0" lps="0" ac_rp_l="0" rt_rp_l="0" l_rp="-1" n_rp="-1"/>
<log type="6" o_id="c3" card_t="2" fact="f2" fact_v="2.2" tags="t2" gr="-1" e="2.5" ac_rp="0" rt_rp="0" lps="0" ac_rp_l="0" rt_rp_l="0" l_rp="-1" n_rp="-1"/>
<log type="6" o_id="c4" card_t="5" fact="f3" fact_v="5.1" tags="t2" gr="-1" e="2.5" ac_rp="0" rt_rp="0" lps="0" ac_rp_l="0" rt_rp_l="0" l_rp="-1" n_rp="-1"><extra>{'cloze': 'Seine', 'index': 0}</extra></log>
<log type="6" o_id="c5" card_t="5" fact="f3" fact_v="5.1" tags="t2" gr="-1" e="2.5" ac_rp="0" rt_rp="0" lps="0" ac_rp_l="0" rt_rp_l="0" l_rp="-1" n_rp="-1"><extra>{'cloze': 'Paris', 'index': 1}</extra></log>
</openSM2sync>`;
  return zipSync({ 'cards.xml': strToU8(xml), METADATA: strToU8('author_name:Someone\n'), 'maps/france.png': new Uint8Array([1, 2, 3]) });
}

const XML1 = `<?xml version="1.0"?>
<mnemosyne core_version="1" time_of_start="${sec(T0 - 100 * DAY)}">
<category active="1"><name>Spanish</name></category>
<item id="a1" gr="3" e="2.5" ac_rp="1" rt_rp="2" lps="0" ac_rp_l="1" rt_rp_l="2" l_rp="95" n_rp="110" u="0"><cat>Spanish</cat><Q>perro</Q><A>dog</A></item>
<item id="a1.inv" gr="0" e="2.5" ac_rp="0" rt_rp="0" lps="0" ac_rp_l="0" rt_rp_l="0" l_rp="0" n_rp="0" u="1"><cat>Spanish</cat><Q>dog</Q><A>perro</A></item>
<item id="a2" gr="0" e="2.5" ac_rp="0" rt_rp="0" lps="0" l_rp="0" n_rp="0"><cat>&lt;default&gt;</cat><Q>gato</Q><A>cat</A></item>
</mnemosyne>`;

describe('Mnemosyne files', () => {
  it('reads XML with entities, CDATA and self-closing elements', () => {
    const doc = parseXml('<a x="1 &amp; 2"><b/><c><![CDATA[<i>raw</i>]]></c>t&#233;</a>');
    const a = doc.children[0];
    expect(a.attrs.x).toBe('1 & 2');
    expect(a.children.map((c) => c.name)).toEqual(['b', 'c']);
    expect(a.children[1].text).toBe('<i>raw</i>');
    expect(a.text).toBe('té');
  });

  it('reads a Mnemosyne 2 cards file: facts, card types, tags, media and where cards stand', () => {
    const col = readMnemosyneCards(cardsFile());
    expect(col.notes).toHaveLength(3);
    const [capital, chat, cloze] = col.notes;
    expect(col.models.get(capital.mid)!.name).toBe('Basic');
    expect(capital.tags).toEqual(['Geography::Capitals']);
    expect(capital.fields[1]).toContain('<img src="france.png">');
    expect(col.models.get(chat.mid)!.name).toBe('Basic (and reversed card)');
    expect(chat.tags).toEqual([]);
    expect(cloze.fields[0]).toBe('The {{c1::Seine}} flows through {{c2::Paris}}.');
    expect(col.cards.filter((c) => c.nid === cloze.id).map((c) => c.ord)).toEqual([0, 1]);
    const seen = col.cards.find((c) => c.nid === capital.id)!;
    expect(seen.type).toBe(2);
    expect(seen.ivl).toBe(15);
    expect(seen.dueAt).toBe(sec(T0 + 10 * DAY) * 1000);
    expect(col.media.get('france.png')).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('reads a Mnemosyne 1 XML export, pairing reverse items', () => {
    const col = readMnemosyneXml(XML1);
    expect(col.notes).toHaveLength(2);
    const perro = col.notes[0];
    expect(col.models.get(perro.mid)!.name).toBe('Basic (and reversed card)');
    expect(perro.tags).toEqual(['Spanish']);
    const [fwd, rev] = col.cards.filter((c) => c.nid === perro.id);
    expect(fwd.type).toBe(2);
    expect(fwd.ivl).toBe(15);
    expect(rev.type).toBe(0);
    expect(col.notes[1].tags).toEqual([]);
  });

  it('plans card lines with due dates for cards already studied', () => {
    const plan = planAnkiImport(readMnemosyneCards(cardsFile()), { folder: 'Mnemosyne', now: T0 });
    const text = plan.files.map((f) => f.text).join('\n');
    expect(text).toContain('Capital of France? :: Paris & more');
    expect(text).toContain('chat ::: cat');
    expect(text).toContain('{{c1::Seine}}');
    const due = plan.events.filter((e) => e.k === 'due');
    expect(due).toHaveLength(1);
  });

  describe('importing into a hive', () => {
    let dir: string;
    let hive: Hive;
    let store: ReviewStore;
    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), 'basalt-mnemo-'));
      writeFileSync(join(dir, 'Welcome.md'), '# Welcome\n');
      hive = await Hive.open(dir);
      store = new ReviewStore(hive, 'dev1', () => T0);
      await store.load();
    });
    afterEach(async () => {
      store.close();
      await hive.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it('keeps when each studied card is due', async () => {
      const file = join(dir, '..', `${dir.split('/').pop()}.cards`);
      writeFileSync(file, cardsFile());
      try {
        const summary = await importAnkiFile(store, file, { folder: 'Mnemosyne' });
        expect(summary.notes).toBe(3);
        expect(summary.media).toBe(1);
        expect(readFileSync(join(dir, 'Attachments', 'Mnemosyne', 'france.png'))).toEqual(Buffer.from([1, 2, 3]));
        const capital = store.cards().find((c) => c.front.startsWith('Capital of France'))!;
        const info = store.cardInfo(capital.id)!;
        expect(info.state).toBe('review');
        expect(info.due).toBe(sec(T0 + 10 * DAY) * 1000);
        expect(store.cards().filter((c) => c.kind === 'cloze')).toHaveLength(2);
      } finally {
        rmSync(file, { force: true });
      }
    });
  });
});
