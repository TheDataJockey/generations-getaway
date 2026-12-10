import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEmailSafety } from './email.js';

function withEnv(vars, fn) {
  const saved = {};
  for (const k of ['VERCEL_ENV', 'EMAIL_OVERRIDE_TO']) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, vars);
  try { return fn(); } finally {
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

test('production sends to the real recipient', () => {
  withEnv({ VERCEL_ENV: 'production' }, () => {
    const r = applyEmailSafety({ to: 'guest@example.com', subject: 'Hi' });
    assert.equal(r.to, 'guest@example.com');
    assert.equal(r.subject, 'Hi');
  });
});

test('preview redirects to Kyle when EMAIL_OVERRIDE_TO is Kyle', () => {
  withEnv({ VERCEL_ENV: 'preview', EMAIL_OVERRIDE_TO: 'Kyle@generationsgetawayfl.com' }, () => {
    const r = applyEmailSafety({ to: 'guest@example.com', subject: 'Hi' });
    assert.equal(r.to, 'kyle@generationsgetawayfl.com');
    assert.match(r.subject, /was: guest@example\.com/);
    assert.equal(r.redirected, true);
  });
});

test('preview with no override, a different override, or no VERCEL_ENV sends nothing', () => {
  withEnv({ VERCEL_ENV: 'preview' }, () => {
    assert.equal(applyEmailSafety({ to: 'guest@example.com', subject: 'Hi' }), null);
  });
  withEnv({ VERCEL_ENV: 'preview', EMAIL_OVERRIDE_TO: 'someone@example.com' }, () => {
    assert.equal(applyEmailSafety({ to: 'guest@example.com', subject: 'Hi' }), null);
  });
  withEnv({}, () => {
    assert.equal(applyEmailSafety({ to: 'guest@example.com', subject: 'Hi' }), null);
  });
});
