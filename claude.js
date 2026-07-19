/**
 * Claude Messages API client.
 *
 * Verified against https://docs.claude.com — POST https://api.anthropic.com/v1/messages
 * with x-api-key and anthropic-version headers.
 *
 * `temperature` is deliberately never sent: it returns HTTP 400 on Opus 4.7
 * and later, so omitting it keeps this code portable across every model.
 */

import { getSystemPrompt } from './prompt.js';

const API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MODEL = 'claude-haiku-4-5';
const DEFAULT_MAX_TOKENS = 600;

/**
 * @param {{role:'user'|'assistant', content:string}[]} messages
 * @param {number} timeoutMs
 * @returns {Promise<string>} the assistant's reply text
 */
export async function askClaude(messages, timeoutMs = 25000) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('claude_not_configured');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || DEFAULT_MODEL,
        max_tokens: Number(process.env.ANTHROPIC_MAX_TOKENS) || DEFAULT_MAX_TOKENS,
        system: getSystemPrompt(),
        messages,
      }),
    });

    if (!res.ok) {
      // Log detail server-side; never surface it to the visitor.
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
