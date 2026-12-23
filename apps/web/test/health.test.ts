import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchHealth } from '../src/health.js';

async function withFetch<T>(impl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test('fetchHealth: petición real al healthcheck con cache no-store', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  await withFetch(
    async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({ status: 'ok', service: 'party-server', timestamp: '2026-01-01T00:00:00.000Z' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
    async () => {
      const health = await fetchHealth('https://backend.example', 1_000);
      assert.equal(health.status, 'ok');
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'https://backend.example/health');
  // Sin caché: la petición siempre llega a Render y puede despertarlo.
  assert.equal(calls[0]?.init?.cache, 'no-store');
  assert.ok(calls[0]?.init?.signal instanceof AbortSignal);
});

test('fetchHealth: una respuesta no OK se rechaza', async () => {
  await withFetch(
    async () => new Response('', { status: 503 }),
    async () => {
      await assert.rejects(
        () => fetchHealth('https://backend.example', 1_000),
        /Health check failed: 503/,
      );
    },
  );
});

test('fetchHealth: el timeout aborta la petición', async () => {
  await withFetch(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      }),
    async () => {
      await assert.rejects(() => fetchHealth('https://backend.example', 5));
    },
  );
});
