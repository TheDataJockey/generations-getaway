import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLE_PIN,
  anyBadgesOverlap,
  buildPressSequence,
  headingFor,
  highlightedKeys,
  normalizePin,
  placeBadges,
  repeatHints,
} from './keypad-guide.js';

test('sample PIN 1234 builds Yale, 1-2-3-4, then checkmark', () => {
  const steps = buildPressSequence(SAMPLE_PIN);
  assert.deepEqual(steps.map((step) => step.order), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(steps.map((step) => step.target), ['logo', '1', '2', '3', '4', 'check']);
  assert.deepEqual(highlightedKeys(SAMPLE_PIN), ['1', '2', '3', '4']);
});

test('heading uses the guest first name when one is entered', () => {
  assert.equal(headingFor('Alex'), 'Welcome, Alex!');
  assert.equal(headingFor('  '), 'Front Door Keypad Guide');
  assert.equal(headingFor(''), 'Front Door Keypad Guide');
});

test('normalizePin accepts 4 to 8 digits and rejects other values', () => {
  assert.equal(normalizePin('1234'), '1234');
  assert.equal(normalizePin('12-34-56'), '123456');
  assert.equal(normalizePin('123'), '');
  assert.equal(normalizePin('123456789'), '');
  assert.equal(normalizePin('12ab'), '');
});

test('4-digit badges stay on the keypad and do not overlap', () => {
  const badges = placeBadges('1234');
  assert.equal(badges.length, 6);
  assert.equal(badges[0].target, 'logo');
  assert.equal(badges[0].order, 1);
  assert.equal(badges[5].target, 'check');
  assert.equal(badges[5].order, 6);
  assert.equal(anyBadgesOverlap(badges), false);
});

test('repeated digits place multiple ordered badges on the same key', () => {
  const badges = placeBadges('1122');
  const onOne = badges.filter((badge) => badge.target === '1');
  const onTwo = badges.filter((badge) => badge.target === '2');
  assert.deepEqual(onOne.map((badge) => badge.order), [2, 3]);
  assert.deepEqual(onTwo.map((badge) => badge.order), [4, 5]);
  assert.equal(anyBadgesOverlap(badges), false);
  assert.deepEqual(repeatHints('1122'), ['Press 1 twice', 'Press 2 twice']);
});

test('non-consecutive repeats still get a press-twice hint', () => {
  assert.deepEqual(repeatHints('1212'), ['Press 1 twice', 'Press 2 twice']);
  const badges = placeBadges('1212');
  assert.equal(badges.filter((badge) => badge.target === '1').length, 2);
  assert.equal(anyBadgesOverlap(badges), false);
});

test('6-digit codes add two extra press badges and stay separated', () => {
  const steps = buildPressSequence('123456');
  assert.equal(steps.length, 8);
  assert.equal(steps.at(-1).order, 8);
  assert.equal(steps.at(-1).target, 'check');
  const badges = placeBadges('123456');
  assert.equal(badges.length, 8);
  assert.equal(anyBadgesOverlap(badges), false);
});

test('a 6-digit code with repeats still places every badge without overlap', () => {
  const badges = placeBadges('100001');
  assert.equal(badges.filter((badge) => badge.target === '0').length, 4);
  assert.equal(anyBadgesOverlap(badges), false);
  assert.deepEqual(repeatHints('100001'), ['Press 0 4 times', 'Press 1 twice']);
});
