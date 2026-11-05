/**
 * LLM client — Claude (Anthropic) primary, NVIDIA Llama fallback.
 *
 * Claude runs the readings whenever ANTHROPIC_API_KEY is set; NVIDIA is kept as
 * a working fallback for the day Anthropic is unreachable (NVIDIA was the old
 * primary and times out intermittently, which is why the order is now this way
 * round). Force either side with LLM_PROVIDER=anthropic|nvidia.
 *
 * Key env vars:
 *   ANTHROPIC_API_KEY    — from console.anthropic.com (primary)
 *   ANTHROPIC_MODEL      — defaults to claude-sonnet-5
 *   ANTHROPIC_MAX_TOKENS — defaults to 2000 (see note on thinking below)
 *   ANTHROPIC_EFFORT     — low | medium | high | xhigh | max (defaults to low)
 *   NVIDIA_API_KEY       — from https://integrate.api.nvidia.com (fallback)
 *   NVIDIA_MODEL         — defaults to meta/llama-3.1-70b-instruct
 *   NVIDIA_MAX_TOKENS    — defaults to 1024
 *   LLM_PROVIDER         — pin the provider instead of auto-selecting
 */

import { getSystemPrompt } from './prompt.js';

// ── NVIDIA / Llama (fallback) ───────────────────────────────────────────────
const NVIDIA_API_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_NVIDIA_MODEL = 'meta/llama-3.1-70b-instruct';
const DEFAULT_MAX_TOKENS = 1024;

// ── Claude (primary) ────────────────────────────────────────────────────────
const CLAUDE_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-5';

// Sonnet 5 thinks by default, and max_tokens caps thinking AND the reply
// TOGETHER — the old 1024 could be eaten by thinking and truncate a reading
// mid-sentence. 2000 leaves room for both; a reading is only ~100 tokens.
const DEFAULT_CLAUDE_MAX_TOKENS = 2000;

// The reading is 3-4 sentences written against a focused style brief: it needs
// instruction-following, not deep reasoning. 'low' keeps a call comfortably
// inside the per-attempt timeout api/chat.js allows (12-20s). Raise it via
// ANTHROPIC_EFFORT — no redeploy needed — if readings come back thin.
const DEFAULT_CLAUDE_EFFORT = 'low';

// `thinking` and `output_config.effort` are rejected by older Claude models, so
// they are only sent to the families that accept them. Keeps ANTHROPIC_MODEL
// safe to point at an older model without a 400.
const SUPPORTS_ADAPTIVE_THINKING = /^claude-(fable-5|mythos-5|opus-5|opus-4-[678]|sonnet-5|sonnet-4-6|haiku-5)/;

// Claude's constrained JSON output is available on 4.5+ model families. Keep
// older model overrides usable: the intake prompt still requests JSON and the
// caller validates it locally, but we do not send an unsupported API field.
const SUPPORTS_STRUCTURED_OUTPUTS = /^claude-(?:fable-5|mythos-(?:5|preview)|opus-(?:5|4-[5-8])|sonnet-(?:5|4-[56])|haiku-(?:5|4-5))(?:-|$)/;

/**
 * Calls NVIDIA Llama via OpenAI-compatible chat/completions.
 *
 * @param {{role:'user'|'assistant', content:string}[]} messages
 * @param {number} timeoutMs
 * @returns {Promise<string>}
 */
async function askNvidia(messages, timeoutMs, systemPrompt) {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) throw new Error('nvidia_not_configured');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload = {
      model: process.env.NVIDIA_MODEL || DEFAULT_NVIDIA_MODEL,
      max_tokens: Number(process.env.NVIDIA_MAX_TOKENS) || DEFAULT_MAX_TOKENS,
      temperature: 0.5,
      top_p: 0.85,
      stream: false,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages,
      ],
    };

    const res = await fetch(NVIDIA_API_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer ' + apiKey,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error('[nvidia] HTTP', res.status, detail.slice(0, 500));
      throw new Error('nvidia_http_' + res.status);
    }

    const data = await res.json();
    const reply = data?.choices?.[0]?.message?.content?.trim() ?? '';
    if (!reply) throw new Error('nvidia_empty_reply');
    return reply;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Claude — the primary path.
 *
 * `temperature` / `top_p` / `top_k` are deliberately never sent: Sonnet 5 (and
 * Opus 4.7+) reject non-default sampling parameters with a 400.
 *
 * @param {{role:'user'|'assistant', content:string}[]} messages
 * @param {number} timeoutMs
 * @returns {Promise<string>}
 */
async function askClaude(
  messages,
  timeoutMs,
  systemPrompt,
  jsonSchema = null,
  modelOverride = null,
  { disableThinking = false, maxTokensOverride = 0 } = {},
) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('llm_not_configured');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // A per-call modelOverride pins ONE request to a specific Claude model — the
    // lightweight Haiku intake classifier uses it. When absent, ANTHROPIC_MODEL
    // (the reading model) applies. The thinking/effort and structured-output
    // gates below key off the resolved model, so Haiku is handled correctly.
    const model = modelOverride || process.env.ANTHROPIC_MODEL || DEFAULT_CLAUDE_MODEL;
    const payload = {
      model,
      max_tokens: maxTokensOverride > 0
        ? maxTokensOverride
        : (Number(process.env.ANTHROPIC_MAX_TOKENS) || DEFAULT_CLAUDE_MAX_TOKENS),
      system: systemPrompt,
      messages,
    };
    if (disableThinking) {
      // The reading is style-constrained instruction-following, not reasoning:
      // thinking tokens bill at the OUTPUT rate and dominate the cost of a
      // ~70-token answer. Turning thinking off (accepted on Sonnet 5) removes
      // that cost; reading.js's quality gate + retry guard the output. Prompt
      // caching is unaffected — toggling thinking does not rebuild the cache.
      // Models predating the `thinking` field ignore its absence.
      if (SUPPORTS_ADAPTIVE_THINKING.test(model)) payload.thinking = { type: 'disabled' };
    } else if (SUPPORTS_ADAPTIVE_THINKING.test(model)) {
      payload.thinking = { type: 'adaptive' };
      payload.output_config = { effort: process.env.ANTHROPIC_EFFORT || DEFAULT_CLAUDE_EFFORT };
    }
    if (jsonSchema && SUPPORTS_STRUCTURED_OUTPUTS.test(model)) {
      payload.output_config = {
        ...(payload.output_config || {}),
        format: {
          type: 'json_schema',
          schema: jsonSchema,
        },
      };
    }

    const res = await fetch(CLAUDE_API_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error('[claude] HTTP', res.status, detail.slice(0, 500));
      throw new Error('claude_http_' + res.status);
    }

    const data = await res.json();

    // Thinking blocks are type 'thinking', so this keeps the reply text only.
    const reply = (data.content || [])
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim();

    // Both of these come back as HTTP 200, so they would otherwise look like a
    // normal (but short or empty) reading. Surface them in the logs instead.
    // A truncated reading ends mid-sentence. Fail rather than return it: the
    // caller retries, and the dispatcher regenerates before anything is sent —
    // the same contract as a timeout. Never deliver half a reading.
    if (data.stop_reason === 'max_tokens') {
      console.error(`[claude] TRUNCATED model=${model} — raise ANTHROPIC_MAX_TOKENS (now ${payload.max_tokens})`);
      throw new Error('claude_truncated');
    }
    if (data.stop_reason === 'refusal') {
      console.error(`[claude] REFUSED model=${model} category=${data.stop_details?.category ?? 'none'}`);
      throw new Error('claude_refusal');
    }

    if (!reply) throw new Error('claude_empty_reply');
    // Token-usage visibility. out=output_tokens INCLUDES thinking tokens (billed
    // at the output rate) — watch it to size the thinking-cost cut. Full input =
    // in + cache_read + cache_write; a nonzero cache_read proves caching engaged.
    const u = data.usage || {};
    console.log(`[claude] usage model=${model} in=${u.input_tokens || 0} cache_read=${u.cache_read_input_tokens || 0} cache_write=${u.cache_creation_input_tokens || 0} out=${u.output_tokens || 0}`);
    return reply;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Which provider a call would use right now. Exported so the logs in
 * api/chat.js report the real provider instead of re-deriving the rule.
 *
 * @returns {'anthropic'|'nvidia'|'NONE_CONFIGURED'}
 */
export function activeProvider() {
  const forced = String(process.env.LLM_PROVIDER || '').trim().toLowerCase();
  if (forced === 'anthropic') return process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'NONE_CONFIGURED';
  if (forced === 'nvidia') return process.env.NVIDIA_API_KEY ? 'nvidia' : 'NONE_CONFIGURED';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.NVIDIA_API_KEY) return 'nvidia';
  return 'NONE_CONFIGURED';
}

/**
 * Main export — Claude when configured, NVIDIA otherwise.
 *
 * @param {{role:'user'|'assistant', content:string}[]} messages
 * @param {number} [timeoutMs=55000]
 * @param {{systemSuffix?: string, systemOverride?: string, jsonSchema?: object|null, model?: string}} [options]
 * @returns {Promise<string>} the assistant's reply text
 */
export async function askLLM(
  messages,
  timeoutMs = 55000,
  { systemSuffix = '', systemOverride = '', jsonSchema = null, model = '', disableThinking = false, maxTokens = 0 } = {},
) {
  const override = String(systemOverride || '').trim();
  const systemPrompt = override || [getSystemPrompt(), String(systemSuffix || '').trim()]
    .filter(Boolean)
    .join('\n\n');
  // `model` pins this ONE call to a specific Claude model (the intake classifier
  // uses Haiku). Anthropic-only: the NVIDIA fallback ignores it and uses
  // NVIDIA_MODEL, so classification still works when Anthropic is unconfigured.
  return activeProvider() === 'nvidia'
    ? askNvidia(messages, timeoutMs, systemPrompt)
    : askClaude(messages, timeoutMs, systemPrompt, jsonSchema, String(model || '').trim() || null, { disableThinking, maxTokensOverride: maxTokens });
}

// Back-compat alias so nothing else in the codebase needs to change yet.
export { askLLM as askClaude };
