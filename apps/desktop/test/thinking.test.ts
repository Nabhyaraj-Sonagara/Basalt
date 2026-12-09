import { describe, expect, it } from 'vitest';
import { splitThinking } from '../src/renderer/lib/thinking';

describe('splitThinking', () => {
  it('leaves ordinary answers alone', () => {
    expect(splitThinking('Hello **there**')).toEqual({ text: 'Hello **there**', thinking: false });
  });
  it('hides finished thinking', () => {
    expect(splitThinking('<think>\nplan it\n</think>\n\nThe answer')).toEqual({ text: 'The answer', thinking: false });
  });
  it('reports a model that is still thinking', () => {
    expect(splitThinking('<think>\nweighing options')).toEqual({ text: '', thinking: true });
    expect(splitThinking('<think>a</think>Part one <think>more')).toEqual({ text: 'Part one ', thinking: true });
  });
  it('drops thinking whose opening tag was in the prompt', () => {
    expect(splitThinking('plan it</think>\nThe answer')).toEqual({ text: 'The answer', thinking: false });
  });
});
