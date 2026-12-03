// Local OpenAI-compatible streaming mock for measuring pipeline speed without an API key.
// Echoes "【译】<source>" for each [[JX:N]]...[[/JX:N]] block.
import http from 'node:http';

/**
 * @param {{ port?: number, ttftMs?: number, chunkChars?: number, chunkDelayMs?: number }} opts
 */
export function startMockLlm(opts = {}) {
  const ttftMs = opts.ttftMs ?? 400;
  const chunkChars = opts.chunkChars ?? 40;
  const chunkDelayMs = opts.chunkDelayMs ?? 50;
  let requests = 0;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      requests++;
      let messages = [];
      try {
        messages = JSON.parse(body || '{}').messages || [];
      } catch {
        // ignore
      }
      const user = messages
        .filter((m) => m.role === 'user')
        .map((m) => m.content)
        .join('\n');
      const blocks = [...user.matchAll(/\[\[JX:(\d+)\]\]([\s\S]*?)\[\[\/JX:\1\]\]/g)];
      const out = blocks.length
        ? blocks.map((b) => `[[JX:${b[1]}]]【译】${b[2]}[[/JX:${b[1]}]]`).join('\n')
        : `【译】${user.slice(0, 500)}`;

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Access-Control-Allow-Origin': '*',
      });
      await new Promise((r) => setTimeout(r, ttftMs));
      for (let i = 0; i < out.length; i += chunkChars) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: out.slice(i, i + chunkChars) } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, chunkDelayMs));
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  return new Promise((resolve) => {
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        get requests() {
          return requests;
        },
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
