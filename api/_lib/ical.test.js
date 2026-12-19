import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ICAL_ACTIVE_STATUSES,
  addDaysIso,
  blockSummary,
  bookingDescription,
  bookingSummary,
  buildIcalCalendar,
  escapeIcalText,
  foldIcalLine,
  handleIcalFeed,
  icalTokenMatches,
  isActiveIcalBooking,
  isIcalFeedRequest,
} from './ical.js';

const NOW = new Date('2026-12-19T17:35:00.000Z');

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    send(payload) { this.body = payload; return this; },
    end(payload) { if (payload !== undefined) this.body = payload; return this; },
  };
}

async function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try { return await fn(); }
  finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function unfold(ics) {
  return ics.replace(/\r\n[ \t]/g, '');
}

test('an unset GG_ICAL_TOKEN never matches, even if the query token is empty', () => {
  assert.equal(icalTokenMatches('', ''), false);
  assert.equal(icalTokenMatches('anything', ''), false);
  assert.equal(icalTokenMatches('anything', undefined), false);
  assert.equal(icalTokenMatches('secret-token', 'secret-token'), true);
  assert.equal(icalTokenMatches('secret-token', 'other-token'), false);
  assert.equal(icalTokenMatches('short', 'a-much-longer-secret'), false);
});

test('missing, wrong, or unset tokens are rejected before any calendar is built', async () => {
  await withEnv({ GG_ICAL_TOKEN: undefined }, async () => {
    const res = mockRes();
    await handleIcalFeed({ method: 'GET', query: { token: 'anything' } }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
    assert.equal(res.body.error, 'Unauthorized.');
  });

  await withEnv({ GG_ICAL_TOKEN: 'correct-feed-token' }, async () => {
    const missing = mockRes();
    await handleIcalFeed({ method: 'GET', query: {} }, missing);
    assert.equal(missing.statusCode, 401);

    const wrong = mockRes();
    await handleIcalFeed({ method: 'GET', query: { token: 'wrong-feed-token' } }, wrong);
    assert.equal(wrong.statusCode, 401);
    assert.equal(String(wrong.body).includes('BEGIN:VCALENDAR'), false);
  });
});

test('cancelled and declined bookings are not active feed stays', () => {
  for (const status of ICAL_ACTIVE_STATUSES) {
    assert.equal(isActiveIcalBooking({ status }), true);
  }
  assert.equal(isActiveIcalBooking({ status: 'cancelled' }), false);
  assert.equal(isActiveIcalBooking({ status: 'canceled' }), false);
  assert.equal(isActiveIcalBooking({ status: 'declined' }), false);
  assert.equal(isActiveIcalBooking({ status: 'refunded' }), false);
});

test('the calendar is valid RFC 5545 with all-day exclusive DTEND dates', () => {
  const ics = buildIcalCalendar({
    now: NOW,
    bookings: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        status: 'confirmed',
        check_in_date: '2026-12-24',
        check_out_date: '2026-12-28',
        booking_source: 'direct',
        confirmation_id: 'RES-1042',
        guests: { first_name: 'Ada' },
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        status: 'cancelled',
        check_in_date: '2026-12-20',
        check_out_date: '2026-12-22',
        booking_source: 'airbnb',
        guests: { first_name: 'CancelledGuest' },
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        status: 'declined',
        check_in_date: '2026-12-29',
        check_out_date: '2027-01-02',
        guests: { first_name: 'DeclinedGuest' },
      },
    ],
    blocks: [
      {
        id: '44444444-4444-4444-8444-444444444444',
        label: 'Owner hold, family',
        start_date: '2026-12-30',
        end_date: '2026-12-31',
        is_blocked: true,
      },
    ],
  });

  assert.equal(ics.startsWith('BEGIN:VCALENDAR\r\n'), true);
  assert.equal(ics.endsWith('END:VCALENDAR\r\n'), true);
  assert.match(ics, /\r\nVERSION:2.0\r\n/);
  assert.match(ics, /\r\nPRODID:-\/\/Generations Getaway\/\/Calendar\/\/EN\r\n/);
  assert.match(ics, /\r\nMETHOD:PUBLISH\r\n/);
  assert.match(ics, /\r\nX-WR-CALNAME:Generations Getaway\r\n/);
  assert.match(ics, /\r\nUID:booking-11111111-1111-4111-8111-111111111111@generationsgetawayfl.com\r\n/);
  assert.match(ics, /\r\nDTSTAMP:20261219T173500Z\r\n/);
  assert.match(ics, /\r\nDTSTART;VALUE=DATE:20261224\r\n/);
  assert.match(ics, /\r\nDTEND;VALUE=DATE:20261228\r\n/);
  assert.match(ics, /\r\nSUMMARY:GG: Ada\r\n/);
  assert.match(unfold(ics), /DESCRIPTION:Booking RES-1042\\nSource: direct\\nStatus: confirmed/);

  // Inclusive block end_date 2026-12-31 becomes exclusive DTEND 2027-01-01.
  assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');
  assert.match(ics, /\r\nUID:block-44444444-4444-4444-8444-444444444444@generationsgetawayfl.com\r\n/);
  assert.match(ics, /\r\nDTSTART;VALUE=DATE:20261230\r\n/);
  assert.match(ics, /\r\nDTEND;VALUE=DATE:20270101\r\n/);
  assert.match(unfold(ics), /SUMMARY:GG: Blocked — Owner hold\\, family/);

  assert.equal(ics.includes('CancelledGuest'), false);
  assert.equal(ics.includes('DeclinedGuest'), false);
  assert.equal(ics.includes('booking-22222222-2222-4222-8222-222222222222'), false);
  assert.equal(ics.includes('booking-33333333-3333-4333-8333-333333333333'), false);
});

test('TEXT values are escaped and long lines are folded at 75 octets', () => {
  assert.equal(escapeIcalText('A; B, C\\D\nE'), 'A\\; B\\, C\\\\D\\nE');

  const long = `SUMMARY:${'A'.repeat(90)}`;
  const folded = foldIcalLine(long);
  const physical = folded.split('\r\n');
  assert.equal(physical.length > 1, true);
  for (const line of physical) {
    assert.equal(Buffer.byteLength(line, 'utf8') <= 75, true);
  }
  assert.equal(physical[1].startsWith(' '), true);
  assert.equal(physical.join('').replace(/ /g, '').startsWith('SUMMARY:'), true);

  const ics = buildIcalCalendar({
    now: NOW,
    bookings: [{
      id: '55555555-5555-4555-8555-555555555555',
      status: 'paid',
      check_in_date: '2027-01-10',
      check_out_date: '2027-01-12',
      booking_source: 'direct',
      guests: { first_name: 'Ann; Marie, Jr\\' },
    }],
  });
  assert.match(unfold(ics), /SUMMARY:GG: Ann\\; Marie\\, Jr\\\\/);
  for (const line of ics.split('\r\n')) {
    if (!line) continue;
    assert.equal(Buffer.byteLength(line, 'utf8') <= 75, true);
  }
});

test('the feed never includes guest email, phone, payment amounts, or door codes', () => {
  const booking = {
    id: '66666666-6666-4666-8666-666666666666',
    status: 'confirmed',
    check_in_date: '2027-02-01',
    check_out_date: '2027-02-05',
    booking_source: 'airbnb',
    confirmation_id: 'RES-2001',
    request_id: 'REQ-9',
    quoted_total: 1840.5,
    total_amount: 1840.5,
    yale_pin_code: '482917',
    guests: {
      first_name: 'Jordan',
      last_name: 'Lee',
      email: 'jordan.lee@example.com',
      phone: '954-555-0199',
      door_pin: '193746',
      street_address: '123 Secret Street',
    },
  };

  assert.equal(bookingSummary(booking), 'GG: Jordan');
  assert.equal(bookingDescription(booking).includes('jordan.lee@example.com'), false);
  assert.equal(blockSummary({ label: 'Pool service' }), 'GG: Blocked — Pool service');

  const ics = buildIcalCalendar({ now: NOW, bookings: [booking], blocks: [] });
  const haystack = ics.toLowerCase();
  for (const leak of [
    'jordan.lee@example.com',
    '954-555-0199',
    '9545550199',
    '482917',
    '193746',
    '1840.5',
    '1840',
    '123 secret street',
    'door_pin',
    'yale_pin',
  ]) {
    assert.equal(haystack.includes(leak), false, `feed leaked ${leak}`);
  }
  assert.equal(ics.includes('GG: Jordan'), true);
  assert.equal(ics.includes('RES-2001'), true);
});

test('calendar feed requests are recognized from the rewrite query or path', () => {
  assert.equal(isIcalFeedRequest({ query: { feed: 'ical' } }), true);
  assert.equal(isIcalFeedRequest({ url: '/api/ical?token=abc' }), true);
  assert.equal(isIcalFeedRequest({ url: '/api/calendar.ics?token=abc' }), true);
  assert.equal(isIcalFeedRequest({ query: {}, url: '/api/pricing' }), false);
});

test('a first name that is actually an email or phone is not used as the summary', () => {
  assert.equal(
    bookingSummary({ booking_source: 'direct', guests: { first_name: 'guest@example.com' } }),
    'GG Stay (direct)',
  );
  assert.equal(
    bookingSummary({ booking_source: 'vrbo', guests: { first_name: '954-555-0100' } }),
    'GG Stay (vrbo)',
  );
});
