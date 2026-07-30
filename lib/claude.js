/**
 * LLM client — NVIDIA Inference API (OpenAI-compatible).
 *
 * Uses the OpenAI /chat/completions endpoint via NVIDIA's gateway so we can
 * run meta/llama-3.3-70b-instruct without the Claude dependency.
 *
 * Key env vars:
 *   NVIDIA_API_KEY   — from https://integrate.api.nvidia.com (required)
 *   NVIDIA_MODEL     — defaults to meta/llama-3.3-70b-instruct
 *   NVIDIA_MAX_TOKENS — defaults to 1024
 *
 * Falls back to ANTHROPIC_API_KEY / Claude if NVIDIA_API_KEY is not set,
 * so the switch is non-breaking during migration.
 */

import { getSystemPrompt } from './prompt.js';

// ── NVIDIA / Llama ──────────────────────────────────────────────────────────
const NVIDIA_API_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_NVIDIA_MODEL = 'meta/llama-3.1-70b-instruct';
const DEFAULT_MAX_TOKENS = 1024;

// ── Claude fallback (kept for rollback) ─────────────────────────────────────
const CLAUDE_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_CLAUDE_MODEL = 'claude-haiku-4-5';

/**
 * Calls NVIDIA Llama via OpenAI-compatible chat/completions.
 *
 * @param {{role:'user'|'assistant', content:string}[]} messages
 * @param {number} timeoutMs
 * @returns {Promise<string>}
 */
async function askNvidia(messages, timeoutMs) {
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
        { role: 'system', content: getSystemPrompt() },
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
 * Claude fallback — used only when NVIDIA_API_KEY is absent.
 *
 * @param {{role:'user'|'assistant', content:string}[]} messages
 * @param {number} timeoutMs
 * @returns {Promise<string>}
 */
async function askClaude(messages, timeoutMs) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('llm_not_configured');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(CLAUDE_API_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || DEFAULT_CLAUDE_MODEL,
        max_tokens: Number(process.env.ANTHROPIC_MAX_TOKENS) || 1024,
        system: getSystemPrompt(),
        messages,
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error('[claude] HTTP', res.status, detail.slice(0, 500));
      throw new Error('claude_http_' + res.status);
    }

    const data = await res.json();
    const reply = (data.content || [])
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim();

    if (!reply) throw new Error('claude_empty_reply');
    return reply;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Main export — routes to NVIDIA if configured, Claude otherwise.
 *
 * @param {{role:'user'|'assistant', content:string}[]} messages
 * @param {number} [timeoutMs=28000]
 * @returns {Promise<string>} the assistant's reply text
 */
export async function askLLM(messages, timeoutMs = 55000) {
  if (process.env.NVIDIA_API_KEY) {
    return askNvidia(messages, timeoutMs);
  }
  return askClaude(messages, timeoutMs);
}

// Back-compat alias so nothing else in the codebase needs to change yet.
export { askLLM as askClaude };