/**
 * Reasoning models (Qwen, DeepSeek and others in LM Studio or Ollama) can stream their
 * thinking inline as <think>…</think>. Hide it: return only the answer, and whether the
 * model is still thinking (an unclosed <think>), so the UI keeps showing its loader.
 */
export function splitThinking(raw: string): { text: string; thinking: boolean } {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/g, '');
  // Some chat templates put the opening tag in the prompt, so only the close arrives.
  const close = text.indexOf('</think>');
  if (close !== -1 && !text.slice(0, close).includes('<think>')) text = text.slice(close + '</think>'.length);
  const open = text.indexOf('<think>');
  const thinking = open !== -1;
  if (thinking) text = text.slice(0, open);
  return { text: text.replace(/^\s+/, ''), thinking };
}
