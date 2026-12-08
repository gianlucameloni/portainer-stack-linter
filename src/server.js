import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { processStack, StackError } from './pipeline.js';

const MAX_BODY = 256 * 1024;

const STATIC = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  return size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8');
}

async function handle(req, res) {
  const path = req.url.split('?')[0];

  if (req.method === 'GET' && path === '/healthz') return send(res, 200, { status: 'ok' });

  if (req.method === 'GET' && Object.hasOwn(STATIC, path)) {
    const [file, type] = STATIC[path];
    return send(res, 200, await readFile(new URL(`../public/${file}`, import.meta.url)), type);
  }

  if (req.method === 'POST' && path === '/api/lint') {
    // Requiring JSON stops other websites from posting here without a CORS preflight.
    if (!req.headers['content-type']?.startsWith('application/json')) {
      return send(res, 415, { error: 'Send application/json.' });
    }
    const body = await readBody(req);
    if (body === null) return send(res, 413, { error: 'The stack is too large (256 KB maximum).' });
    let stack;
    try {
      stack = JSON.parse(body)?.stack;
    } catch {
      return send(res, 400, { error: 'Malformed request.' });
    }
    try {
      return send(res, 200, processStack(stack));
    } catch (error) {
      if (error instanceof StackError) return send(res, 422, { error: error.message });
      throw error;
    }
  }

  return send(res, 404, { error: 'Not found.' });
}

export const createApp = () =>
  createServer((req, res) => {
    handle(req, res).catch((error) => {
      // Never log request content: stacks contain secrets.
      console.error(`${req.method} ${req.url} failed: ${error.name}`);
      if (!res.headersSent) send(res, 500, { error: 'Internal error.' });
    });
  });

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8080);
  const server = createApp().listen(port, () => console.log(`Listening on http://localhost:${port}`));
  server.on('error', (error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    console.error(`Port ${port} is already in use. Pick another one, for example: PORT=${port + 1} npm start`);
    process.exit(1);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
}
