import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../src/server.js';

const server = createApp();
let base;

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (body, type = 'application/json') =>
  fetch(`${base}/api/lint`, { method: 'POST', headers: { 'Content-Type': type }, body });

test('serves the UI and the health check', async () => {
  for (const path of ['/', '/app.js', '/style.css', '/healthz']) {
    assert.equal((await fetch(base + path)).status, 200, path);
  }
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
});

test('lints a posted stack', async () => {
  const response = await post(JSON.stringify({ stack: 'services:\n  a:\n    image: a:1\n' }));
  assert.equal(response.status, 200);
  assert.match((await response.json()).stack, /image: a:1/);
});

test('rejects bad requests', async () => {
  assert.equal((await post('{', 'application/json')).status, 400);
  assert.equal((await post('{}', 'text/plain')).status, 415);
  assert.equal((await post('{}')).status, 422);
  assert.equal((await post(JSON.stringify({ stack: 'x'.repeat(300_000) }))).status, 413);
});
