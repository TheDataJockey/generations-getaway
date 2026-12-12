import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGuestToken, verifyGuestToken } from './guest-session.js';

const GUEST = '11111111-1111-4111-8111-111111111111';

function withSecret(fn) {
  const savedKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const savedGuest = process.env.GUEST_TOKEN_SECRET;
  delete process.env.GUEST_TOKEN_SECRET;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only-guest-session-secret';
  try { return fn(); }
  finally {
    if (savedKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = savedKey;
    if (savedGuest === undefined) delete process.env.GUEST_TOKEN_SECRET;
    else process.env.GUEST_TOKEN_SECRET = savedGuest;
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

test('a missing signing secret fails closed, and GUEST_TOKEN_SECRET wins', () => {
  const savedKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const savedGuest = process.env.GUEST_TOKEN_SECRET;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.GUEST_TOKEN_SECRET;
  try {
    assert.equal(makeGuestToken(GUEST), null);
    assert.equal(verifyGuestToken('anything.1.sig'), null);

    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';
    process.env.GUEST_TOKEN_SECRET = 'dedicated-guest-secret';
    const token = makeGuestToken(GUEST);
    assert.equal(verifyGuestToken(token), GUEST);
    delete process.env.GUEST_TOKEN_SECRET;
    assert.equal(verifyGuestToken(token), null);
    const serviceToken = makeGuestToken(GUEST);
    assert.equal(verifyGuestToken(serviceToken), GUEST);
  } finally {
    if (savedKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = savedKey;
    if (savedGuest === undefined) delete process.env.GUEST_TOKEN_SECRET;
    else process.env.GUEST_TOKEN_SECRET = savedGuest;
  }
});
