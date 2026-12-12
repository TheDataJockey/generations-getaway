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

test('plain 10-digit and +1 phone numbers are removed', () => {
  const clean = redactGuestPii('Call 7165550146 or +1 7165550146 or +17165550146.');
  assert.equal(clean.includes('7165550146'), false);
  assert.equal(clean.includes('+1'), false);
  assert.equal(clean.includes('+17165550146'), false);
  assert.equal((clean.match(/\[phone removed\]/g) || []).length, 3);
});

test('a leading 1 and an 11-digit number starting with 1 are removed whole', () => {
  const dashed = redactGuestPii('Call 1-716-555-0145 tonight.');
  assert.equal(dashed.includes('1-'), false);
  assert.equal(dashed.includes('716'), false);
  assert.match(dashed, /\[phone removed\]/);

  const bare = redactGuestPii('Also 17165550145.');
  assert.equal(bare.includes('17165550145'), false);
  assert.match(bare, /\[phone removed\]/);
});

test('a dot-separated Luhn card is removed, and everyday numbers stay', () => {
  const card = redactGuestPii('Paid with 4111.1111.1111.1111 yesterday.');
  assert.equal(card.includes('4111'), false);
  assert.match(card, /\[payment number removed\]/);

  const kept = redactGuestPii(
    'Stay GG-RES-2026-0001 on 2026-12-15 costs $1,499.00. Door code 4821. Reference 111111111111111.'
  );
  assert.match(kept, /GG-RES-2026-0001/);
  assert.match(kept, /2026-12-15/);
  assert.match(kept, /\$1,499\.00/);
  assert.match(kept, /4821/);
  assert.match(kept, /111111111111111/);
  assert.equal(kept.includes('[phone removed]'), false);
  assert.equal(kept.includes('[payment number removed]'), false);
});

test('Amex 4-6-5 and other Luhn card runs are removed, and a non-card digit run stays', () => {
  const amex = redactGuestPii('Card 3782 822463 10005 and 3782-822463-10005.');
  assert.equal(amex.includes('3782'), false);
  assert.equal(amex.includes('822463'), false);
  assert.equal(amex.includes('10005'), false);
  assert.equal((amex.match(/\[payment number removed\]/g) || []).length, 2);

  const notACard = redactGuestPii('Reference 111111111111111 stays.');
  assert.match(notACard, /111111111111111/);
  assert.equal(notACard.includes('[payment number removed]'), false);
});
