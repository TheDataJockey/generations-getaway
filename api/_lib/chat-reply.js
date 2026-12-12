/**
 * Wording and HTML for the guest Ask Us reply.
 * The guest is told the hosts were contacted only when the
 * email to the owner was actually accepted.
 */

const HOST_INBOX = 'bookings@generationsgetawayfl.com';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function formatAnswerHtml(answer) {
  const safe = escapeHtml(answer)
    .replace(/\n\n/g, '</p><p>')
    .replace(/\n/g, '<br>');
  return `<p>${safe}</p>`;
}

/**
 * lookupFailed: the model call failed or its reply could not be read.
 * notified: Resend accepted an email to the owner.
 */
export function guestFallbackCopy({ notified, lookupFailed }) {
  if (lookupFailed && notified) {
    return "I'm having trouble looking that up right now. I've passed your question to the hosts, and they will follow up.";
  }
  if (lookupFailed) {
    return `I'm having trouble looking that up right now, and I could not reach the hosts. Please email ${HOST_INBOX} and they will help.`;
  }
  if (notified) {
    return "I don't have that in the house guide. I've passed your question to the hosts, and they will follow up.";
  }
  return `I don't have that in the house guide, and I could not reach the hosts just now. Please email ${HOST_INBOX} and they will help.`;
}

export function parseGuestModelReply(text) {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(trimmed.slice(start, end + 1));
    const status = obj.status === 'answered' || obj.status === 'unknown' ? obj.status : null;
    const answer = typeof obj.answer === 'string' ? obj.answer.trim() : '';
    if (!status || !answer) return null;
    if (answer.length > 2000) return { status, answer: answer.slice(0, 2000) };
    return { status, answer };
  } catch {
    return null;
  }
}

export function knowledgePrompt(entries) {
  const body = (entries || []).length
    ? entries.map((entry, index) => (
      `${index + 1}. Q: ${entry.question}\nA: ${String(entry.answer || '').slice(0, 1500)}`
    )).join('\n\n')
    : '(No house knowledge has been saved.)';

  return `You answer questions from a guest staying at Generations Getaway, a short-term rental in Fort Lauderdale, Florida.

Use ONLY the house knowledge below, plus ordinary courtesy such as a greeting or "you're welcome". Do not invent property facts, access details, prices, or local tips that are not written in the knowledge.

If the knowledge does not answer the question, set status to "unknown". The answer in that case must say you will pass the question to the hosts. Do not guess and do not give general how-to steps.

HOUSE KNOWLEDGE:
${body}

Reply with one JSON object and nothing else:
{"status":"answered","answer":"..."}
or
{"status":"unknown","answer":"I'll pass this to the hosts."}`;
}
