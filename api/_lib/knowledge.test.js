import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  directMatch,
  generateKeywords,
  keywordsFor,
  splitGuide,
} from './knowledge.js';

const ENTRIES = [
  { id: 'address', question: 'What’s the address', keywords: [], answer: 'the house address', is_active: true },
  { id: 'fire', question: 'Where is the fire extinguisher', keywords: [], answer: 'by the kitchen', is_active: true },
  { id: 'grill', question: 'Where are the grill cleaning tools', keywords: ['grill', 'cleaner', 'grates'], answer: 'in the drawer', is_active: true },
  { id: 'plugs', question: 'Where are plugs for cell phone?', keywords: ['charger', 'phone', 'plugs', 'outlet'], answer: 'by the beds', is_active: true },
];

test('an entry matches its own question even with no keywords', () => {
  const hit = directMatch("What's the address", ENTRIES);
  assert.equal(hit.id, 'address');
  assert.equal(directMatch('Where is the fire extinguisher?', ENTRIES).id, 'fire');
});

test('a different topic does not take the address entry', () => {
  assert.equal(directMatch('What is the wifi password?', ENTRIES), null);
  assert.equal(directMatch('How do I heat the pool?', ENTRIES), null);
});

test('keywords are filled in from the question', () => {
  const words = generateKeywords("What's the address", '647 example terrace');
  assert.ok(words.includes('address'));
  const merged = keywordsFor('Where is the grill', 'in the drawer', ['brush']);
  assert.ok(merged.includes('grill'));
  assert.ok(merged.includes('brush'));
});

test('a markdown guide becomes reviewable entries', () => {
  const entries = splitGuide(`
# WiFi
Network name and where the router sits.

## Pool
The heater switch is on the equipment pad.

Q: Where is parking?
A: Use the driveway.
`);
  assert.ok(entries.length >= 2);
  assert.equal(entries[0].category, 'wifi_tech');
  assert.match(entries[0].answer, /router/i);
  assert.ok(entries.every(entry => entry.question && entry.answer && entry.keywords.length));
});
