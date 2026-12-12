import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactGuestPii } from './redact.js';

test('emails, phones, and card numbers are removed before a model sees them', () => {
  const raw = 'Guest ada@example.com called 954-555-0199 and paid with 4242 4242 4242 4242. Rate is $350.';
  const clean = redactGuestPii(raw);
  assert.equal(clean.includes('ada@example.com'), false);
  assert.equal(clean.includes('954-555-0199'), false);
  assert.equal(clean.includes('4242'), false);
  assert.match(clean, /\[email removed\]/);
  assert.match(clean, /\[phone removed\]/);
  assert.match(clean, /\[payment number removed\]/);
  assert.match(clean, /\$350/);
});
