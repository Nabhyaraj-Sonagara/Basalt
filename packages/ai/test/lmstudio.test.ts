import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createProvider, openAiBaseUrl } from '../src';

// Behaves like LM Studio: real routes live under /v1, and anything else gets
// 200 with { "error": "Unexpected endpoint or method. (GET /models)" }.
let server: Server;
let host = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'qwen3-8b' }, { id: 'gemma-3-4b' }] }));
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Local hello' } }] })}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `Unexpected endpoint or method. (${req.method} ${req.url})` }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  host = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

const collect = async (it: AsyncIterable<string>) => {
  let s = '';
  for await (const t of it) s += t;
  return s;
};
const lmstudio = (baseUrl: string) => createProvider({ id: 'lmstudio', kind: 'openai-compatible', label: 'LM Studio', baseUrl, model: 'qwen3-8b' });

describe('OpenAI-compatible endpoints', () => {
  it('adds /v1 to a bare host and port, and strips pasted endpoint paths', () => {
    expect(openAiBaseUrl('http://localhost:1234')).toBe('http://localhost:1234/v1');
    expect(openAiBaseUrl('http://localhost:1234/')).toBe('http://localhost:1234/v1');
    expect(openAiBaseUrl('http://localhost:1234/v1/chat/completions')).toBe('http://localhost:1234/v1');
    expect(openAiBaseUrl('http://localhost:1234/v1/models/')).toBe('http://localhost:1234/v1');
    expect(openAiBaseUrl('https://openrouter.ai/api/v1')).toBe('https://openrouter.ai/api/v1');
    expect(openAiBaseUrl('https://api.groq.com/openai/v1')).toBe('https://api.groq.com/openai/v1');
    expect(openAiBaseUrl(undefined)).toBe('https://api.openai.com/v1');
  });

  it('works with LM Studio when the endpoint is entered without /v1', async () => {
    const p = lmstudio(host);
    expect(await p.listModels()).toEqual(['gemma-3-4b', 'qwen3-8b']);
    expect(await collect(p.stream({ messages: [{ role: 'user', content: 'hi' }] }))).toBe('Local hello');
  });

  it('reports an error sent with a 200 instead of an empty list or a silent reply', async () => {
    const p = lmstudio(`${host}/wrong`);
    await expect(p.listModels()).rejects.toThrow(/LM Studio couldn't list models: Unexpected endpoint or method\. \(GET \/wrong\/models\)\. Check the endpoint URL/);
    await expect(collect(p.stream({ messages: [{ role: 'user', content: 'hi' }] }))).rejects.toThrow(/LM Studio couldn't answer: Unexpected endpoint/);
  });
});
