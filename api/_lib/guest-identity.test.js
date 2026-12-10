import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldsToKeep, nameKey, orderedPair, redactCustomerNumber } from './guest-identity.js';

test('a guest-facing error does not keep a customer number', () => {
  const raw = 'duplicate key value violates unique constraint (GG-C-0007) on customer_number';
  const clean = redactCustomerNumber(raw);
  assert.equal(clean.includes('GG-C-0007'), false);
  assert.equal(clean.toLowerCase().includes('customer_number'), false);
});

test('name key ignores case and extra spaces', () => {
  assert.equal(nameKey('  Jordan', 'Hale'), 'jordan hale');
  assert.equal(nameKey('JORDAN', '  hale '), 'jordan hale');
  assert.equal(nameKey('Mary Ann', 'Smith'), nameKey('mary   ann', 'smith'));
  assert.equal(nameKey('Jordan', ''), null);
  assert.equal(nameKey('', 'Hale'), null);
});

test('a pair of guests has one order', () => {
  const a = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const b = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  assert.deepEqual(orderedPair(b, a), [a, b]);
  assert.deepEqual(orderedPair(a, b), [a, b]);
  assert.equal(orderedPair(a, a), null);
});

test('the surviving guest keeps their own portal PIN', () => {
  const patch = fieldsToKeep(
    { pin_code: '2468', door_pin: '2468', email: 'jordan@example.com', phone: '555' },
    { pin_code: '1357', door_pin: '1357', email: 'j.hale@example.com', phone: '444' },
  );
  assert.equal(patch.pin_code, undefined);
  assert.equal(patch.door_pin, undefined);
  assert.equal(patch.email, undefined);
  assert.equal(patch.phone, undefined);
});

test('a survivor with no PIN inherits the other login and a blank email', () => {
  const patch = fieldsToKeep(
    { pin_code: null, door_pin: null, email: null, phone: null },
    {
      pin_code: '1357',
      pin_set_by_guest: true,
      door_pin: '9090',
      email: 'sam@example.com',
      phone: '555',
      activated_at: '2026-01-01T00:00:00Z',
    },
  );
  assert.equal(patch.pin_code, '1357');
  assert.equal(patch.pin_set_by_guest, true);
  assert.equal(patch.door_pin, '9090');
  assert.equal(patch.email, 'sam@example.com');
  assert.equal(patch.phone, '555');
  assert.equal(patch.is_active, true);
});

test('the shared Airbnb address is not copied onto the survivor as their email', () => {
  const patch = fieldsToKeep(
    { email: null, pin_code: '1111' },
    { email: 'airbnb@generationsgetawayfl.com', pin_code: '2222' },
  );
  assert.equal(patch.email, undefined);
  assert.equal(patch.pin_code, undefined);
});
