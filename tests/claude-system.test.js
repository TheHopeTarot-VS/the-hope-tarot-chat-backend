import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { askLLM } from '../lib/claude.js';

test('reading-only system suffix is appended to the active system prompt', { concurrency: false }, async () => {
  const previous = {
    key: process.env.ANTHROPIC_API_KEY,
    provider: process.env.LLM_PROVIDER,
    model: process.env.ANTHROPIC_MODEL,
  };
  process.env.ANTHROPIC_API_KEY = 'mock-key';
  process.env.LLM_PROVIDER = 'anthropic';
  process.env.ANTHROPIC_MODEL = 'claude-3-5-sonnet-20241022';

  let payload;
  const fetchMock = mock.method(globalThis, 'fetch', async (_url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: 'Mock response' }],
      stop_reason: 'end_turn',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  try {
    const result = await askLLM(
      [{ role: 'user', content: 'Test' }],
      5_000,
      { systemSuffix: 'READING ONLY: no greeting and 45-65 words.' },
    );
    assert.equal(result, 'Mock response');
    assert.match(payload.system, /READING ONLY: no greeting and 45-65 words\.$/);
  } finally {
    fetchMock.mock.restore();
    if (previous.key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous.key;
    if (previous.provider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = previous.provider;
    if (previous.model === undefined) delete process.env.ANTHROPIC_MODEL;
    else process.env.ANTHROPIC_MODEL = previous.model;
  }
});
