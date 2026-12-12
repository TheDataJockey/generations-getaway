import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGuestToken, verifyGuestToken } from './guest-session.js';

const GUEST = '11111111-1111-4111-8111-111111111111';

function withSecret(fn) {
  const saved = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only-guest-session-secret';
  try { return fn(); }
  finally {
    if (saved === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = saved;
  }
}

test('a guest token verifies and a tampered or expired token does not', () => {
  withSecret(() => {
    const token = makeGuestToken(GUEST);
    assert.equal(verifyGuestToken(token), GUEST);
    assert.equal(verifyGuestToken(token + 'x'), null);
    assert.equal(verifyGuestToken(''), null);
    assert.equal(verifyGuestToken('not-a-token'), null);

    const [id, expires] = token.split('.');
    const expired = `${id}.${Date.now() - 1000}.deadbeef`;
    assert.equal(verifyGuestToken(expired), null);
    assert.equal(expires > Date.now(), true);
  });
});
