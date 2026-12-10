import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStayConfirmation, paymentSummary, PORTAL_URL } from './stay-confirmation.js';
import { emailStyles } from './email.js';

const chris = {
  confirmation_id: 'GG-RES-2026-0008',
  status: 'confirmed',
  booking_source: 'direct',
  payment_status: 'pending',
  check_in_date: '2027-02-04',
  check_out_date: '2027-02-09',
  num_guests: 2,
  quoted_total: '1624.99',
  total_amount: '1624.99',
  amount_received: null,
  balance_due: '1624.99',
  deposit_amount: '0.00',
  balance_amount: '1624.99',
  stripe_payment_link_url: null,
};
const guest = { first_name: 'Chris', last_name: 'Louisos', email: 'guest@example.com',
                customer_number: 'GG-C-0006', pin_code: '7391', door_pin: '7391' };

test('direct booking with a balance: reservation, dates, guests, total, amount due, no link', () => {
  const { subject, html, text, payment } = buildStayConfirmation({ guest, booking: chris, emailStyles });
  assert.equal(payment.kind, 'due');
  assert.match(subject, /GG-RES-2026-0008/);
  for (const body of [html, text]) {
    assert.match(body, /GG-RES-2026-0008/);
    assert.match(body, /February 4, 2027/);
    assert.match(body, /February 9, 2027/);
    assert.match(body, /\$1,624\.99/);
    assert.match(body, /Amount due: /);
    assert.match(body, /secure payment\s+request/);
    assert.ok(body.includes(PORTAL_URL));
    assert.match(body, /last name/);
    assert.match(body, /PIN/);
  }
  assert.doesNotMatch(html, /Pay \$1,624\.99 Securely/);
});

test('never shows the admin-only customer number or any PIN', () => {
  const { html, text, subject } = buildStayConfirmation({ guest, booking: chris, emailStyles });
  for (const body of [html, text, subject]) {
    assert.doesNotMatch(body, /GG-C-/);
    assert.doesNotMatch(body, /7391/);
  }
});

test('includes a Stripe link only when the booking already has one', () => {
  const withLink = { ...chris, stripe_payment_link_url: 'https://buy.stripe.com/test_abc' };
  const r = buildStayConfirmation({ guest, booking: withLink, emailStyles });
  assert.match(r.html, /https:\/\/buy\.stripe\.com\/test_abc/);
  assert.match(r.html, /Pay \$1,624\.99 Securely/);
});

test('paid in full, complimentary and Airbnb wording', () => {
  assert.equal(paymentSummary({ ...chris, amount_received: '1624.99' }).kind, 'paid');
  assert.equal(paymentSummary({ ...chris, quoted_total: 0, total_amount: 0 }).kind, 'complimentary');
  assert.equal(paymentSummary({ ...chris, payment_status: 'external' }).kind, 'airbnb');
  const a = buildStayConfirmation({ guest, booking: { ...chris, payment_status: 'external' }, emailStyles });
  assert.match(a.html, /collected by Airbnb/);
});

test('deposit arrangement shows the deposit and balance due date', () => {
  const p = paymentSummary({ ...chris, deposit_amount: '812.50', balance_due_date: '2027-01-21' });
  assert.equal(p.deposit_outstanding, 812.5);
  const r = buildStayConfirmation({ guest, booking: { ...chris, deposit_amount: '812.50', balance_due_date: '2027-01-21' }, emailStyles });
  assert.match(r.html, /deposit of <strong>\$812\.50<\/strong>/);
  assert.match(r.html, /January 21, 2027/);
});

test('guest name is HTML-escaped', () => {
  const r = buildStayConfirmation({ guest: { first_name: '<b>X</b>' }, booking: chris, emailStyles });
  assert.doesNotMatch(r.html, /<b>X<\/b>/);
  assert.match(r.html, /&lt;b&gt;X&lt;\/b&gt;/);
});
