import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatAnswerHtml, guestFallbackCopy, parseGuestModelReply } from './chat-reply.js';

const NOT_NOTIFIED = /notified our team|i've passed your question|passed your question to the hosts/i;

test('the guest is not told the hosts were contacted when email failed', () => {
  const unknown = guestFallbackCopy({ notified: false, lookupFailed: false });
  const broken = guestFallbackCopy({ notified: false, lookupFailed: true });
  assert.doesNotMatch(unknown, NOT_NOTIFIED);
  assert.doesNotMatch(broken, NOT_NOTIFIED);
  assert.match(unknown, /could not reach the hosts/i);
  assert.match(unknown, /bookings@generationsgetawayfl.com/);
  assert.match(broken, /could not reach the hosts/i);
});

test('the guest is told the question was passed on only after the email is accepted', () => {
  const unknown = guestFallbackCopy({ notified: true, lookupFailed: false });
  const broken = guestFallbackCopy({ notified: true, lookupFailed: true });
  assert.match(unknown, /passed your question to the hosts/i);
  assert.match(broken, /passed your question to the hosts/i);
  assert.match(broken, /trouble looking that up/i);
});

test('model JSON is read and stray HTML in an answer is escaped', () => {
  const parsed = parseGuestModelReply('```json\n{"status":"unknown","answer":"I will pass this to the hosts."}\n```');
  assert.equal(parsed.status, 'unknown');
  assert.equal(parseGuestModelReply('sure, the pool is 82 degrees'), null);
  const html = formatAnswerHtml('Use <script>alert(1)</script>\nand enjoy');
  assert.equal(html.includes('<script>'), false);
  assert.match(html, /&lt;script&gt;/);
});
