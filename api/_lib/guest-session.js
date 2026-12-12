/**
 * Guest portal session tokens.
 * Format: <guestId>.<expiresMs>.<hmac>
 * Self-verifying: nothing is stored, a changed token fails the
 * signature check, and the token expires after 12 hours.
 */

import crypto from 'crypto';

const GUEST_SESSION_HOURS = 12;

function guestTokenSecret() {
  const dedicated = (process.env.GUEST_TOKEN_SECRET || '').trim();
  if (dedicated) return dedicated;
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return serviceKey || null;
}

export function makeGuestToken(guestId) {
  const secret = guestTokenSecret();
  if (!secret || !guestId) return null;
  const expires = Date.now() + GUEST_SESSION_HOURS * 3600 * 1000;
  const body = `${guestId}.${expires}`;
  const sig = crypto.createHmac('sha256', secret)
    .update(body)
    .digest('hex');
  return `${body}.${sig}`;
}

/** Returns the guest id if the token is valid and unexpired, else null. */
export function verifyGuestToken(token) {
  const secret = guestTokenSecret();
  if (!secret || !token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [guestId, expiresStr, sig] = parts;
  const expires = Number(expiresStr);
  if (!guestId || !Number.isFinite(expires) || Date.now() > expires) return null;

  const expected = crypto.createHmac('sha256', secret)
    .update(`${guestId}.${expiresStr}`)
    .digest('hex');

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  return guestId;
}
