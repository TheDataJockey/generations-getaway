/**
 * One place for the Claude model the guest chat and the admin
 * assistant call. Anthropic's model overview (checked Dec 2026)
 * lists claude-sonnet-5-5 as the current Sonnet model.
 * Set ANTHROPIC_MODEL to a newer id when Anthropic publishes one.
 * https://platform.claude.com/docs/en/models/overview
 */

export const ANTHROPIC_MODEL_DEFAULT = 'claude-sonnet-5-5';

// Anthropic's versioning guide recommends the latest API version.
// As of Dec 2026 that is 2026-10-21, which is also the header in the
// Messages API examples. 2023-06-01 is still a valid older version.
// https://platform.claude.com/docs/en/api/versioning
export const ANTHROPIC_VERSION = '2026-10-21';

export function anthropicModel() {
  const chosen = (process.env.ANTHROPIC_MODEL || ANTHROPIC_MODEL_DEFAULT).trim();
  return chosen || ANTHROPIC_MODEL_DEFAULT;
}

/**
 * Call the Messages API. Returns { ok, status, text, error }.
 * Never throws, and never includes the API key in the error text.
 */
async function postMessage({ system, messages, maxTokens, effort }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  let response;
  try {
    response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
        // This project's key already authenticates with x-api-key.
        // The current docs also show Authorization: Bearer.
        'x-api-key': apiKey,
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: anthropicModel(),
        max_tokens: maxTokens,
        ...(effort ? { output_config: { effort } } : {}),
        system,
        messages,
      }),
    });
  } catch (err) {
    return { ok: false, status: 0, text: '', error: err.message || 'Network error' };
  }

  const raw = await response.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { data = null; }

  if (!response.ok) {
    const message = data?.error?.message || raw.slice(0, 300) || `HTTP ${response.status}`;
    return { ok: false, status: response.status, text: '', error: message };
  }

  const text = (data?.content || [])
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim();

  return { ok: true, status: response.status, text, error: '' };
}

export async function createMessage({ system, messages, maxTokens = 800, effort = 'low' }) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return { ok: false, status: 0, text: '', error: 'ANTHROPIC_API_KEY is not set' };
  }

  const first = await postMessage({ system, messages, maxTokens, effort });
  // Older accounts reject output_config. Retry once without it.
  if (!first.ok && first.status === 400 && /output_config|effort/i.test(first.error || '')) {
    return postMessage({ system, messages, maxTokens, effort: null });
  }
  return first;
}
