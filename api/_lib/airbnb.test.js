import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AIRBNB_PLACEHOLDER_EMAIL,
  airbnbMoneyColumns,
  airbnbZeroPricing,
  isAirbnbChannelBooking,
  isDeliverableGuestEmail,
  isPlaceholderGuestEmail,
  resolveGuestEmail,
} from './airbnb.js';

test('placeholder inbox is recognized and is not deliverable', () => {
  assert.equal(isPlaceholderGuestEmail('  Airbnb@GenerationsGetawayFL.com '), true);
  assert.equal(isDeliverableGuestEmail(AIRBNB_PLACEHOLDER_EMAIL), false);
  assert.equal(isDeliverableGuestEmail(''), false);
  assert.equal(isDeliverableGuestEmail('jordan@example.com'), true);
});

test('a priced stay that heard about us on Airbnb is not a channel stay', () => {
  assert.equal(isAirbnbChannelBooking({
    booking_source: 'airbnb',
    payment_status: 'pending',
    quoted_total: 1200,
    amount_received: 0,
  }), false);
  assert.equal(isAirbnbChannelBooking({
    booking_source: 'direct',
    payment_status: 'pending',
    quoted_total: 0,
  }), false);
});

test('external status and a hand-zeroed Airbnb stay are channel stays', () => {
  assert.equal(isAirbnbChannelBooking({
    booking_source: 'direct',
    payment_status: 'external',
    quoted_total: 0,
  }), true);
  assert.equal(isAirbnbChannelBooking({
    booking_source: 'airbnb',
    payment_status: 'pending',
    quoted_total: 0,
    total_amount: 0,
    amount_received: 0,
    stripe_payment_link_url: null,
  }), true);
  assert.equal(isAirbnbChannelBooking({
    booking_source: 'airbnb',
    payment_status: 'pending',
    quoted_total: 0,
    amount_received: 0,
    stripe_payment_link_url: 'https://pay.stripe.com/example',
  }), false);
});

test('Airbnb money columns are all zero with no due date', () => {
  const money = airbnbMoneyColumns();
  assert.equal(money.nightly_rate, 0);
  assert.equal(money.quoted_subtotal, 0);
  assert.equal(money.quoted_tax, 0);
  assert.equal(money.quoted_total, 0);
  assert.equal(money.total_amount, 0);
  assert.equal(money.deposit_amount, 0);
  assert.equal(money.balance_amount, 0);
  assert.equal(money.balance_due, 0);
  assert.equal(money.balance_due_date, null);
  assert.equal(money.discount_code, null);
  assert.equal(money.payment_status, 'external');
  assert.equal(money.payment_method, 'airbnb');
  assert.deepEqual(airbnbZeroPricing(3).tax_components, []);
  assert.equal(airbnbZeroPricing(3).total, 0);
  assert.equal(airbnbZeroPricing(3).nights, 3);
});

test('Airbnb bookings may omit email; the placeholder is stored as null', () => {
  assert.deepEqual(resolveGuestEmail('', { airbnbChannel: true }), {
    email: null, omitted: true, placeholder: false,
  });
  assert.deepEqual(resolveGuestEmail(AIRBNB_PLACEHOLDER_EMAIL, { airbnbChannel: true }), {
    email: null, omitted: true, placeholder: true,
  });
  assert.equal(resolveGuestEmail('jordan@example.com', { airbnbChannel: true }).email, 'jordan@example.com');
});

test('the placeholder is rejected off an Airbnb booking and never becomes a guest email', () => {
  const rejected = resolveGuestEmail(AIRBNB_PLACEHOLDER_EMAIL, { airbnbChannel: false });
  assert.equal(typeof rejected.error, 'string');
  assert.equal(resolveGuestEmail('', { airbnbChannel: false }).error, 'A valid email is required.');
});

test('every airbnb* address at the real or misspelled domain is a placeholder', () => {
  for (const addr of [
    'airbnb@generationsgetawayfl.com',
    'airbnb@generationsgetwawayfl.com',
    'airbnbguest@generationsgetwawayfl.com',
    'airbnbguest@generationsgetawayfl.com',
    '  AirbnbGuest@GenerationsGetWawayFL.com  ',
    'airbnb-reservations@generationsgetawayfl.com',
  ]) {
    assert.equal(isPlaceholderGuestEmail(addr), true, addr);
    assert.equal(isDeliverableGuestEmail(addr), false, addr);
    assert.deepEqual(resolveGuestEmail(addr, { airbnbChannel: true }), {
      email: null, omitted: true, placeholder: true,
    }, addr);
    assert.equal(typeof resolveGuestEmail(addr, { airbnbChannel: false }).error, 'string', addr);
  }
});

test('real guest addresses are not placeholders', () => {
  for (const addr of [
    'jordan@example.com',
    'gwendolyn@generationsgetwawayfl.com',
    'airbnb@gmail.com',
    'notairbnb@generationsgetawayfl.com',
    'airbnbgenerationsgetwawayfl.com',
    '',
    null,
  ]) {
    assert.equal(isPlaceholderGuestEmail(addr), false, String(addr));
  }
  assert.equal(isDeliverableGuestEmail('jordan@example.com'), true);
});

test('the browser and the API share one placeholder helper', async () => {
  const shared = await import('../../js/airbnb-placeholder.js');
  assert.equal(shared.isPlaceholderGuestEmail, isPlaceholderGuestEmail);
});
