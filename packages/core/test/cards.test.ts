import { describe, expect, it } from 'vitest';
import { clozeNumbers, deckOf, isCardNote, normalizeDeck, parseCards, renderCloze, stripCloze, writeBlockId } from '../src/cards';

describe('parseCards', () => {
  it('reads single-line cards, with and without a reverse', () => {
    const cards = parseCards('# Capitals\n\nFrance :: Paris\n- Spain ::: Madrid\n', 'Geo/Capitals.md');
    expect(cards.map((c) => [c.kind, c.front, c.back, c.line])).toEqual([
      ['basic', 'France', 'Paris', 2],
      ['basic', 'Spain', 'Madrid', 3],
      ['reverse', 'Madrid', 'Spain', 3],
    ]);
    expect(cards[0].deck).toBe('Geo');
    expect(cards[0].provisional).toBe(true);
    expect(cards[1].key).toBe(cards[2].key);
    expect(cards[2].id).toBe(`${cards[1].key}/r`);
  });

  it('reads multi-line cards split by ? and ??', () => {
    const text = 'What are the\nprimary colours?\n?\nRed\nBlue\nYellow\n\nTerm\n??\nDefinition ^c-abc123\n';
    const cards = parseCards(text, 'n.md');
    expect(cards).toHaveLength(3);
    expect(cards[0]).toMatchObject({ front: 'What are the\nprimary colours?', back: 'Red\nBlue\nYellow', line: 0, endLine: 5 });
    expect(cards[1]).toMatchObject({ id: 'c-abc123', front: 'Term', back: 'Definition', provisional: false, endLine: 9 });
    expect(cards[2]).toMatchObject({ id: 'c-abc123/r', front: 'Definition', back: 'Term' });
  });

  it('makes one card per cloze number, with hints and nesting', () => {
    const cards = parseCards('{{c1::Canberra::city}} is the capital of {{c2::Australia}} ^c-zzz999', 'n.md');
    expect(cards.map((c) => c.id)).toEqual(['c-zzz999/c1', 'c-zzz999/c2']);
    expect(cards[0].front).toBe('<span class="cloze">[city]</span> is the capital of Australia');
    expect(cards[0].back).toBe('<span class="cloze">Canberra</span> is the capital of Australia');
    expect(cards[1].front).toBe('Canberra is the capital of <span class="cloze">[…]</span>');
    const nested = '{{c1::Canberra was {{c2::founded}}}} in 1913';
    expect(clozeNumbers(nested)).toEqual([1, 2]);
    expect(renderCloze(nested, 1, 'front')).toBe('<span class="cloze">[…]</span> in 1913');
    expect(renderCloze(nested, 2, 'front')).toBe('Canberra was <span class="cloze">[…]</span> in 1913');
    expect(stripCloze(nested)).toBe('Canberra was founded in 1913');
    expect(clozeNumbers('{{c1,3::x}}')).toEqual([1, 3]);
  });

  it('ignores code, comments, links, URLs and headings', () => {
    const text = [
      '```',
      'a :: b',
      '```',
      '`x :: y` is code',
      '%% hidden :: card %%',
      'See [[Note::odd]] and https://example.com',
      '## Heading :: not a card',
      'C++ uses std:::weird',
      'real :: card',
    ].join('\n');
    expect(parseCards(text, 'n.md').map((c) => c.front)).toEqual(['real']);
  });

  it('keeps provisional ids stable and distinct', () => {
    const a = parseCards('Q :: A\nQ :: A', 'n.md');
    expect(a[0].id).not.toBe(a[1].id);
    expect(parseCards('Q :: A', 'n.md')[0].id).toBe(a[0].id);
    expect(parseCards('Q :: A', 'other.md')[0].id).not.toBe(a[0].id);
    // A block id that isn't a card id is scoped to its note.
    expect(parseCards('Q :: A ^intro', 'n.md')[0].id).toBe('n.md#^intro');
  });

  it('takes the deck from frontmatter or the folder', () => {
    expect(parseCards('---\ndeck: Languages::French\n---\nchat :: cat', 'x/y.md')[0].deck).toBe('Languages/French');
    expect(deckOf('Top.md')).toBe('Default');
    expect(normalizeDeck(' a / b ')).toBe('a/b');
  });

  it('decides which notes hold cards', () => {
    expect(isCardNote({ frontmatter: {}, tags: ['cards'] })).toBe(true);
    expect(isCardNote({ frontmatter: {}, tags: ['cards/french'] })).toBe(true);
    expect(isCardNote({ frontmatter: { cards: true }, tags: [] })).toBe(true);
    expect(isCardNote({ frontmatter: {}, tags: ['cardsharp'] })).toBe(false);
    expect(isCardNote({ frontmatter: {}, tags: [] }, 'all')).toBe(true);
  });

  it('writes a block id at the end of a line', () => {
    expect(writeBlockId('a\nQ :: A  \nb', 1, 'c-1')).toBe('a\nQ :: A ^c-1\nb');
    expect(writeBlockId('Q :: A\r\n', 0, 'c-1')).toBe('Q :: A ^c-1\r\n');
  });
});

describe('mind map cards', () => {
  const note = ['---', 'view: mindmap', 'tags: [cards]', '---', '# Cells', '', '- Organelles', '  - Nucleus', '  - Mitochondria ^c-mito', '    - makes ATP', '- Size :: tiny'].join('\n');

  it('asks for the children of each branch, with the path as context', async () => {
    const { parseCards } = await import('../src/cards');
    const cards = parseCards(note, 'Bio/Cells.md');
    const branch = cards.find((c) => c.front.includes('**Organelles**'))!;
    expect(branch.front).toBe('Cells › **Organelles**');
    expect(branch.back).toBe('- Nucleus\n- Mitochondria');
    const mito = cards.find((c) => c.front.includes('Mitochondria'))!;
    expect(mito.front).toBe('Cells › Organelles › **Mitochondria**');
    expect(mito.id).toBe('c-mito');
    // A line that is already a card stays one card.
    expect(cards.filter((c) => c.front === 'Size')).toHaveLength(1);
    expect(cards).toHaveLength(3);
  });

  it('keeps card ids out of the mind map text and writes them back', async () => {
    const { parseMindmap, serializeMindmap } = await import('../src/mindmap');
    const root = parseMindmap(note, 'Cells');
    const mito = root.children[0].children[1];
    expect(mito.text).toBe('Mitochondria');
    expect(serializeMindmap(root, note)).toContain('  - Mitochondria ^c-mito\n');
  });

  it('can be turned off', async () => {
    const { parseCards } = await import('../src/cards');
    expect(parseCards(note.replace('view: mindmap', 'view: mindmap\nmindmap-cards: false'), 'Bio/Cells.md')).toHaveLength(1);
  });
});
