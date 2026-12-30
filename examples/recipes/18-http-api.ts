import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createDemoApi } from '../http-api.js';

// Exercise the real HTTP example on an ephemeral loopback port, then shut it down.
const api = createDemoApi();
api.server.listen(0, '127.0.0.1');
await once(api.server, 'listening');
const address = api.server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;
try {
  const response = await fetch(`${base}/runs`, {
    method: 'POST',
    body: JSON.stringify({ text: 'hello' }),
  });
  assert.equal(response.status, 202);
  const started: unknown = await response.json();
  assert.ok(
    typeof started === 'object' &&
      started !== null &&
      'runId' in started &&
      typeof started.runId === 'string',
  );
  const url = `${base}/runs/${started.runId}`;
  const disconnected = new AbortController();
  await fetch(`${url}/events`, { signal: disconnected.signal });
  disconnected.abort();
  // Independent SSE consumers can watch the same run while another endpoint polls it.
  const [first, second, status] = await Promise.all([
    fetch(`${url}/events`),
    fetch(`${url}/events`),
    fetch(url),
  ]);
  assert.equal(status.status, 200);
  for (const events of [first, second]) {
    assert.match(await events.text(), /"status":"completed"/);
  }
  assert.equal((await fetch(`${base}/runs/missing`)).status, 404);
  assert.equal((await fetch(`${base}/runs`, { method: 'POST', body: '{' })).status, 400);
  assert.equal((await fetch(`${base}/runs`, { method: 'POST', body: '{"text":1}' })).status, 400);
  assert.equal(
    (await fetch(`${base}/runs`, { method: 'POST', body: 'x'.repeat(16_385) })).status,
    413,
  );
  console.log('HTTP startup, polling, two SSE clients and input validation passed.');
} finally {
  await api.close();
}
