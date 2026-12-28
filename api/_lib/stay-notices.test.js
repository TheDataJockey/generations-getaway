import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LAS_OLAS_BRIDGE_NOTICE,
  LAS_OLAS_BRIDGE_WINDOW_END,
  LAS_OLAS_BRIDGE_WINDOW_START,
  applyPortalTravelNotice,
  lasOlasBridgeNoticeForStay,
  stayOverlapsLasOlasBridgeClosure,
} from './stay-notices.js';
import { buildDayBeforeReminder, buildWelcomeEmail } from './email.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

const guest = { first_name: 'Alex', last_name: 'Rivera', email: 'guest@example.com', door_pin: '2468' };

function booking(checkIn, checkOut) {
  return {
    check_in_date: checkIn,
    check_out_date: checkOut,
    yale_pin_code: '2468',
  };
}

test('Las Olas Bridge notice is overnight-only guest copy', () => {
  assert.equal(LAS_OLAS_BRIDGE_WINDOW_START, '2027-01-10');
  assert.equal(LAS_OLAS_BRIDGE_WINDOW_END, '2027-02-25');
  assert.match(LAS_OLAS_BRIDGE_NOTICE, /closed overnight, Sunday through Thursday, 8 PM to 6 AM/);
  assert.match(LAS_OLAS_BRIDGE_NOTICE, /It is open during the day/);
  assert.doesNotMatch(LAS_OLAS_BRIDGE_NOTICE, /full[- ]time/i);
  assert.doesNotMatch(LAS_OLAS_BRIDGE_NOTICE, /closed all day/i);
});

test('stay entirely inside the closure window gets the notice', () => {
  const stay = booking('2027-01-18', '2027-01-22');
  assert.equal(stayOverlapsLasOlasBridgeClosure(stay), true);
  assert.equal(lasOlasBridgeNoticeForStay(stay), LAS_OLAS_BRIDGE_NOTICE);
});

test('stay partially overlapping the start of the window gets the notice', () => {
  const stay = booking('2027-01-08', '2027-01-12');
  assert.equal(stayOverlapsLasOlasBridgeClosure(stay), true);
  assert.equal(lasOlasBridgeNoticeForStay(stay), LAS_OLAS_BRIDGE_NOTICE);
});

test('stay partially overlapping the end of the window gets the notice', () => {
  const stay = booking('2027-02-23', '2027-02-28');
  assert.equal(stayOverlapsLasOlasBridgeClosure(stay), true);
  assert.equal(lasOlasBridgeNoticeForStay(stay), LAS_OLAS_BRIDGE_NOTICE);
});

test('inclusive boundary stays on January 10 and February 25 get the notice', () => {
  assert.equal(stayOverlapsLasOlasBridgeClosure(booking('2027-01-05', '2027-01-10')), true);
  assert.equal(stayOverlapsLasOlasBridgeClosure(booking('2027-02-25', '2027-02-28')), true);
});

test('stay outside the window does not get the notice', () => {
  assert.equal(stayOverlapsLasOlasBridgeClosure(booking('2027-01-03', '2027-01-09')), false);
  assert.equal(lasOlasBridgeNoticeForStay(booking('2027-01-03', '2027-01-09')), '');
  assert.equal(stayOverlapsLasOlasBridgeClosure(booking('2027-02-26', '2027-03-02')), false);
  assert.equal(lasOlasBridgeNoticeForStay(booking('2026-12-20', '2026-12-27')), '');
});

test('welcome email includes the exact notice only when the stay overlaps', () => {
  const inside = buildWelcomeEmail({ guest, booking: booking('2027-01-18', '2027-01-22') });
  const startOverlap = buildWelcomeEmail({ guest, booking: booking('2027-01-08', '2027-01-12') });
  const endOverlap = buildWelcomeEmail({ guest, booking: booking('2027-02-23', '2027-02-28') });
  const outside = buildWelcomeEmail({ guest, booking: booking('2027-03-10', '2027-03-14') });

  for (const message of [inside, startOverlap, endOverlap]) {
    assert.ok(message.html.includes(LAS_OLAS_BRIDGE_NOTICE));
    assert.ok(message.text.includes(LAS_OLAS_BRIDGE_NOTICE));
    assert.doesNotMatch(message.html, /full[- ]time/i);
    assert.doesNotMatch(message.text, /full[- ]time/i);
  }

  assert.equal(outside.html.includes(LAS_OLAS_BRIDGE_NOTICE), false);
  assert.equal(outside.text.includes(LAS_OLAS_BRIDGE_NOTICE), false);
});

test('day-before reminder includes the exact notice only when the stay overlaps', () => {
  const inside = buildDayBeforeReminder({ guest, booking: booking('2027-02-01', '2027-02-05') });
  const outside = buildDayBeforeReminder({ guest, booking: booking('2026-11-01', '2026-11-05') });

  assert.ok(inside.html.includes(LAS_OLAS_BRIDGE_NOTICE));
  assert.ok(inside.text.includes(LAS_OLAS_BRIDGE_NOTICE));
  assert.equal(outside.html.includes(LAS_OLAS_BRIDGE_NOTICE), false);
  assert.equal(outside.text.includes(LAS_OLAS_BRIDGE_NOTICE), false);
});

test('pre-arrival copy stays free of internal operational notes', () => {
  const message = buildWelcomeEmail({ guest, booking: booking('2027-01-18', '2027-01-22') });
  for (const body of [message.html, message.text, LAS_OLAS_BRIDGE_NOTICE]) {
    assert.doesNotMatch(body, /iAquaLink (login|password|username)/i);
    assert.doesNotMatch(body, /take (the )?garbage out/i);
    assert.doesNotMatch(body, /roll (the )?bins/i);
  }
});

function fakePortalRoot() {
  const banner = { hidden: true, textContent: '' };
  const text = { textContent: '' };
  return {
    banner,
    text,
    getElementById(id) {
      if (id === 'travelNotice') return banner;
      if (id === 'travelNoticeText') return text;
      return null;
    },
  };
}

test('guest portal shows the travel notice for an overlapping stay', () => {
  const root = fakePortalRoot();
  const result = applyPortalTravelNotice(booking('2027-01-18', '2027-01-22'), root);
  assert.equal(result.visible, true);
  assert.equal(result.text, LAS_OLAS_BRIDGE_NOTICE);
  assert.equal(root.banner.hidden, false);
  assert.equal(root.text.textContent, LAS_OLAS_BRIDGE_NOTICE);
});

test('guest portal hides the travel notice for a non-overlapping stay', () => {
  const root = fakePortalRoot();
  const result = applyPortalTravelNotice(booking('2027-03-10', '2027-03-14'), root);
  assert.equal(result.visible, false);
  assert.equal(result.text, '');
  assert.equal(root.banner.hidden, true);
  assert.equal(root.text.textContent, '');
});

test('guest portal page uses the shared stay-notice helper', () => {
  const html = readFileSync(join(ROOT, 'welcome.html'), 'utf8');
  assert.match(html, /from '\/js\/stay-notices\.js'/);
  assert.match(html, /applyPortalTravelNotice\(guest\)/);
  assert.match(html, /id="travelNotice"/);
  assert.doesNotMatch(html, /2027-01-10/);
  assert.doesNotMatch(html, /Las Olas Bridge will be closed/);
});
