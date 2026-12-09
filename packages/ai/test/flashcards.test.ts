import { describe, expect, it } from 'vitest';
import { appendCards as appendFlashcards, parseCards } from '@basalt/core';
import { extractFlashcards, flashcardsPrompt } from '../src/flashcards';

describe('flashcards', () => {
  it('asks for the chosen style and count, using only the note', () => {
    const p = flashcardsPrompt({ title: 'Peru', text: 'Lima is the capital of Peru.', count: 80, style: 'cloze', instructions: 'Spanish only' });
    expect(p.system).toMatch(/\{\{c1::word\}\}/);
    expect(p.system).toMatch(/at most 50 cards/);
    expect(p.system).toMatch(/Never invent/);
    expect(p.user).toMatch(/"Peru"/);
    expect(p.user).toMatch(/Also: Spanish only/);
  });

  it('keeps only valid card lines, without bullets, numbers or chatter', () => {
    const out = `Sure! Here are your cards:
\`\`\`
1. What is the capital of Peru? :: Lima
- **Hola** ::: Hello
* {{c1::Lima}} is on the coast.
Just some text without a card
## Heading
2. What is the capital of Peru? :: Lima
Bad :: line :: with too many
\`\`\``;
    const cards = extractFlashcards(out);
    expect(cards.map((c) => c.line)).toEqual(['What is the capital of Peru? :: Lima', 'Hola ::: Hello', '{{c1::Lima}} is on the coast.']);
    expect(cards.map((c) => c.kind)).toEqual(['basic', 'reverse', 'cloze']);
    expect(cards[2].front).toBe('[…] is on the coast.');
    expect(() => extractFlashcards('I cannot help with that.')).toThrow(/didn't write any cards/);
  });

  it('appends under a Flashcards heading and tags the note so the cards are read', () => {
    const plain = appendFlashcards('# Peru\n\nLima is the capital.\n', ['Capital of Peru? :: Lima'], false);
    expect(plain).toBe('---\ntags: [cards]\n---\n# Peru\n\nLima is the capital.\n\n## Flashcards\n\nCapital of Peru? :: Lima\n');
    expect(parseCards(plain, 'Peru.md')).toHaveLength(1);

    const withFm = appendFlashcards('---\ntags: [geo]\n---\n# Peru\n', ['A :: B'], false);
    expect(withFm.startsWith('---\ntags: [geo, cards]\n---\n# Peru\n')).toBe(true);
    const noTags = appendFlashcards('---\ndeck: Geo\n---\nText\n', ['A :: B'], false);
    expect(noTags.startsWith('---\ndeck: Geo\ntags: [cards]\n---\nText')).toBe(true);

    const existing = appendFlashcards('# Peru\n\n## Flashcards\n\nA :: B\n\n## Sources\n\nWiki\n', ['C :: D'], true);
    expect(existing).toBe('# Peru\n\n## Flashcards\n\nA :: B\nC :: D\n\n## Sources\n\nWiki\n');
  });
});
