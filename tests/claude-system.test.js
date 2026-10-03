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

test('dedicated system override and JSON schema are sent together on supported Claude models', { concurrency: false }, async () => {
  const previous = {
    key: process.env.ANTHROPIC_API_KEY,
    provider: process.env.LLM_PROVIDER,
    model: process.env.ANTHROPIC_MODEL,
  };
  process.env.ANTHROPIC_API_KEY = 'mock-key';
  process.env.LLM_PROVIDER = 'anthropic';
  process.env.ANTHROPIC_MODEL = 'claude-sonnet-5';

  let payload;
  const fetchMock = mock.method(globalThis, 'fetch', async (_url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: '{"decision":"no_question"}' }],
      stop_reason: 'end_turn',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  try {
    await askLLM(
      [{ role: 'user', content: 'Test' }],
      5_000,
      {
        systemOverride: 'INTAKE CLASSIFIER ONLY',
        jsonSchema: {
          type: 'object',
          properties: { decision: { type: 'string' } },
          required: ['decision'],
          additionalProperties: false,
        },
      },
    );
    assert.equal(payload.system, 'INTAKE CLASSIFIER ONLY');
    assert.equal(payload.output_config.effort, 'low');
    assert.equal(payload.output_config.format.type, 'json_schema');
    assert.equal(payload.output_config.format.schema.additionalProperties, false);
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

test('a per-call model option pins the request without touching ANTHROPIC_MODEL', { concurrency: false }, async () => {
  const previous = {
    key: process.env.ANTHROPIC_API_KEY,
    provider: process.env.LLM_PROVIDER,
    model: process.env.ANTHROPIC_MODEL,
  };
  process.env.ANTHROPIC_API_KEY = 'mock-key';
  process.env.LLM_PROVIDER = 'anthropic';
  process.env.ANTHROPIC_MODEL = 'claude-sonnet-5'; // the reading model

  let payload;
  const fetchMock = mock.method(globalThis, 'fetch', async (_url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: '{"decision":"no_question"}' }],
      stop_reason: 'end_turn',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  try {
    // Classifier call: pinned to Haiku, and Haiku still gets the JSON schema…
    await askLLM(
      [{ role: 'user', content: 'Classify' }],
      5_000,
      {
        systemOverride: 'INTAKE CLASSIFIER ONLY',
        jsonSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
        model: 'claude-haiku-4-5-20251001',
      },
    );
    assert.equal(payload.model, 'claude-haiku-4-5-20251001');
    assert.equal(payload.output_config.format.type, 'json_schema');
    // …but no adaptive-thinking/effort block (unsupported on Haiku 4.5).
    assert.equal(payload.output_config.effort, undefined);
    assert.equal(payload.thinking, undefined);

    // Reading call: no model option → uses ANTHROPIC_MODEL, unaffected.
    await askLLM([{ role: 'user', content: 'Read' }], 5_000, { systemOverride: 'READING' });
    assert.equal(payload.model, 'claude-sonnet-5');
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

test('older Claude model overrides do not receive unsupported structured-output fields', { concurrency: false }, async () => {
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
      content: [{ type: 'text', text: '{"decision":"no_question"}' }],
      stop_reason: 'end_turn',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  try {
    await askLLM(
      [{ role: 'user', content: 'Return JSON' }],
      5_000,
      {
        systemOverride: 'INTAKE CLASSIFIER ONLY',
        jsonSchema: {
          type: 'object',
          properties: { decision: { type: 'string' } },
          required: ['decision'],
          additionalProperties: false,
        },
      },
    );
    assert.equal(payload.system, 'INTAKE CLASSIFIER ONLY');
    assert.equal(payload.output_config, undefined);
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
