// Writing flashcards from a note. The model answers in Basalt's own card syntax, so what it
// writes is ordinary note text the person can read, edit or delete.

export type FlashcardStyle = 'basic' | 'reverse' | 'cloze' | 'mixed';

export const FLASHCARD_STYLES: { id: FlashcardStyle; label: string }[] = [
  { id: 'mixed', label: 'Mixed' },
  { id: 'basic', label: 'Question and answer' },
  { id: 'reverse', label: 'Both directions' },
  { id: 'cloze', label: 'Fill in the blank' },
];

const STYLE: Record<FlashcardStyle, string> = {
  basic: 'Write question-and-answer cards: one card per line as "Question :: Answer".',
  reverse: 'Write cards that are studied in both directions, like a term and its meaning: one card per line as "Term ::: Meaning".',
  cloze: 'Write fill-in-the-blank cards: one sentence per line with the key word or phrase hidden as {{c1::word}}. Use c2, c3 for more blanks in the same sentence only when each is worth testing alone.',
  mixed: 'Use "Question :: Answer" for most cards, "Term ::: Meaning" for vocabulary and definitions, and {{c1::word}} clozes for facts best tested inside a sentence. One card per line.',
};

export interface FlashcardsInput {
  title?: string;
  text: string;
  count: number;
  style: FlashcardStyle;
  instructions?: string;
}

export function flashcardsPrompt(input: FlashcardsInput): { system: string; user: string } {
  const n = Math.max(1, Math.min(50, Math.round(input.count)));
  const system = [
    'You write spaced-repetition flashcards from notes in a Markdown notes app.',
    STYLE[input.style],
    'Good cards test one idea each, are short, and can be answered without seeing the note. Put context in the question when needed ("In Spanish, ...").',
    'Only use facts stated in the note. Never invent facts.',
    'Keep any Markdown, math ($...$) or [[wikilinks]] the note uses when they help.',
    'Do not use "::" anywhere else in a line, and never put a card over more than one line.',
    `Write at most ${n} cards. Output only the cards, one per line, with no numbering, bullets, headings, explanations or code fences.`,
  ].join('\n');
  const parts = [`Write flashcards from this note${input.title ? ` ("${input.title}")` : ''}:\n\n${input.text.slice(0, 40000)}`];
  if (input.instructions?.trim()) parts.push(`Also: ${input.instructions.trim()}`);
  return { system, user: parts.join('\n\n') };
}

/** A card line the model wrote, checked to be valid card syntax. */
export interface GeneratedCard {
  line: string;
  kind: 'basic' | 'reverse' | 'cloze';
  front: string;
  back: string;
}

const CLOZE = /\{\{c\d+(?:,\d+)*::[^}]+?\}\}/;

/** Pulls card lines out of a model's answer, dropping chatter, bullets, numbering and fences. */
export function extractFlashcards(output: string, max = 50): GeneratedCard[] {
  let text = output.replace(/\r\n/g, '\n');
  const fence = /```[\w-]*\n([\s\S]*?)```/.exec(text);
  if (fence) text = fence[1];
  const out: GeneratedCard[] = [];
  const seen = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw
      .trim()
      .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/^\*\*(.+?)\*\*(?=\s*:{2,3}\s)/, '$1')
      .trim();
    if (!line || /^#/.test(line)) continue;
    let card: GeneratedCard | null = null;
    const rev = /^(.+?)\s+:::\s+(.+)$/.exec(line);
    const basic = /^(.+?)\s+::\s+(.+)$/.exec(line);
    if (rev && !rev[2].includes('::')) card = { line: `${rev[1].trim()} ::: ${rev[2].trim()}`, kind: 'reverse', front: rev[1].trim(), back: rev[2].trim() };
    else if (basic && !CLOZE.test(line) && !basic[2].includes('::')) card = { line: `${basic[1].trim()} :: ${basic[2].trim()}`, kind: 'basic', front: basic[1].trim(), back: basic[2].trim() };
    else if (CLOZE.test(line)) card = { line, kind: 'cloze', front: line.replace(/\{\{c\d+(?:,\d+)*::([^}]+?)(?:::[^}]*)?\}\}/g, '[…]'), back: line.replace(/\{\{c\d+(?:,\d+)*::([^}]+?)(?:::[^}]*)?\}\}/g, '$1') };
    if (!card) continue;
    const key = card.line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(card);
    if (out.length >= max) break;
  }
  if (!out.length) throw new Error("The assistant didn't write any cards. Try again, or pick another model.");
  return out;
}
