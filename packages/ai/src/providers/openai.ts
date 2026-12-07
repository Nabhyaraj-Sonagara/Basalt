import { httpError, sseData } from '../sse';
import type { ChatProvider, ChatRequest, Embedder, ProviderConfig } from '../types';

/**
 * The API root of an OpenAI-compatible server. People often paste just the host and port
 * (`http://localhost:1234`) or a full endpoint (`…/v1/chat/completions`); both mean `…/v1`.
 */
export function openAiBaseUrl(url?: string): string {
  let base = (url || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  base = base.replace(/\/(chat\/completions|completions|models|embeddings)$/, '');
  try {
    const u = new URL(base);
    if (u.pathname === '' || u.pathname === '/') return `${base}/v1`;
  } catch {
    /* not a URL; fetch will say so */
  }
  return base;
}

/** Some servers (LM Studio) answer an unknown path with 200 and `{ "error": "…" }`. */
function bodyError(label: string, j: unknown, what: string): Error | null {
  const e = (j as { error?: unknown } | null)?.error;
  if (!e) return null;
  const msg = typeof e === 'string' ? e : String((e as { message?: unknown }).message ?? JSON.stringify(e));
  return new Error(`${label} couldn't ${what}: ${msg}. Check the endpoint URL; OpenAI-compatible servers usually end in /v1 (LM Studio: http://127.0.0.1:1234/v1).`);
}

/**
 * OpenAI and any OpenAI-compatible endpoint (Ollama, LM Studio, OpenRouter, Groq, Mistral, vLLM…).
 */
export class OpenAIProvider implements ChatProvider {
  constructor(readonly config: ProviderConfig) {}

  get baseUrl(): string {
    return openAiBaseUrl(this.config.baseUrl);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.config.apiKey) h.authorization = `Bearer ${this.config.apiKey}`;
    return h;
  }

  async *stream(req: ChatRequest): AsyncIterable<string> {
    const messages = [
      ...(req.system ? [{ role: 'system', content: req.system }] : []),
      ...req.messages.map((m) =>
        m.images?.length
          ? { role: m.role, content: [{ type: 'text', text: m.content }, ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mediaType};base64,${i.data}` } }))] }
          : { role: m.role, content: m.content },
      ),
    ];
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model: this.config.model, messages, stream: true, ...(req.maxTokens ? { max_completion_tokens: req.maxTokens } : {}) }),
      signal: req.signal,
    });
    if (!res.ok) throw await httpError(res, this.config.label);
    if (/application\/json/i.test(res.headers.get('content-type') ?? '')) {
      // Not a stream: an error body sent with 200, or a server that ignores `stream: true`.
      const j = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
      const err = bodyError(this.config.label, j, 'answer');
      if (err) throw err;
      const text = j?.choices?.[0]?.message?.content;
      if (typeof text === 'string') {
        if (text) yield text;
        return;
      }
      throw new Error(`${this.config.label} sent an unexpected reply. Check the endpoint URL; OpenAI-compatible servers usually end in /v1.`);
    }
    for await (const data of sseData(res, req.signal)) {
      if (data === '[DONE]') return;
      let j: { choices?: { delta?: { content?: string } }[]; error?: unknown };
      try {
        j = JSON.parse(data);
      } catch {
        continue; // keep-alive lines
      }
      const err = bodyError(this.config.label, j, 'answer');
      if (err) throw err;
      const text = j.choices?.[0]?.delta?.content;
      if (text) yield text;
    }
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/models`, { headers: this.headers() });
    if (!res.ok) throw await httpError(res, this.config.label);
    const j = (await res.json().catch(() => null)) as { data?: { id: string }[] } | null;
    const err = bodyError(this.config.label, j, 'list models');
    if (err) throw err;
    if (!Array.isArray(j?.data)) throw new Error(`${this.config.label} didn't return a model list. Check the endpoint URL; OpenAI-compatible servers usually end in /v1.`);
    return j.data.map((m) => m.id).sort();
  }
}

export class OpenAIEmbedder implements Embedder {
  readonly id: string;
  dims = 0;
  constructor(private config: ProviderConfig) {
    this.id = `${config.kind}:${config.baseUrl ?? ''}:${config.embeddingModel}`;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    const base = openAiBaseUrl(this.config.baseUrl);
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.config.apiKey) headers.authorization = `Bearer ${this.config.apiKey}`;
    const res = await fetch(`${base}/embeddings`, { method: 'POST', headers, body: JSON.stringify({ model: this.config.embeddingModel, input: texts }), signal });
    if (!res.ok) throw await httpError(res, this.config.label);
    const j = (await res.json()) as { data: { embedding: number[]; index: number }[] };
    const err = bodyError(this.config.label, j, 'embed notes');
    if (err) throw err;
    const out = j.data.sort((a, b) => a.index - b.index).map((d) => normalize(Float32Array.from(d.embedding)));
    this.dims = out[0]?.length ?? this.dims;
    return out;
  }
}

export function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
