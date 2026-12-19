/**
 * FILE: api/_lib/ical.js
 * SHARED BY: api/pricing.js (private owner calendar feed)
 * ============================================================
 * PURPOSE:
 *   Builds a privacy-safe RFC 5545 iCalendar document from
 *   Generations Getaway bookings and blocked date ranges, and
 *   checks the feed token in constant time.
 *
 * WHY THIS LIVES BEHIND /api/pricing:
 *   Vercel Hobby allows 12 serverless functions. The site already
 *   uses that many api/*.js files, so the feed is served from the
 *   existing pricing function via /api/ical and /api/calendar.ics.
 *
 * PRIVACY:
 *   The feed is for Kyle's calendar apps. SUMMARY / DESCRIPTION
 *   may include a guest first name, booking source, status, and
 *   a reservation/request code. They must never include email,
 *   phone, street address, payment amounts, or door lock codes.
 */

import crypto from 'crypto';
import { supabase } from './supabase.js';

export const ICAL_PRODID = '-//Generations Getaway//Calendar//EN';
export const ICAL_CALNAME = 'Generations Getaway';
export const ICAL_UID_DOMAIN = 'generationsgetawayfl.com';

// Same statuses the admin dashboard calendar shows as occupying dates.
// Cancelled / declined / refunded stays are left off the feed.
export const ICAL_ACTIVE_STATUSES = [
  'confirmed',
  'inquiry',
  'pending',
  'paid',
  'checked_in',
  'completed',
];

const INACTIVE_STATUSES = new Set(['cancelled', 'canceled', 'declined', 'refunded']);

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /(?<!\d)(?:\+1[\s.-]?|1[\s.-])?(?:\(\d{3}\)[\s.-]?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?!\d)/;

/** Constant-time token check. Unequal lengths still hash first so timingSafeEqual can run. */
export function icalTokenMatches(provided, expected) {
  const secret = String(expected ?? '').trim();
  if (!secret) return false;
  const a = crypto.createHash('sha256').update(String(provided ?? ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(secret, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function isActiveIcalBooking(booking) {
  const status = String(booking?.status || '').trim().toLowerCase();
  if (!status || INACTIVE_STATUSES.has(status)) return false;
  return ICAL_ACTIVE_STATUSES.includes(status);
}

export function escapeIcalText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/** Fold a content line to 75 octets, per RFC 5545 §3.1. Continuation lines start with a space. */
export function foldIcalLine(line) {
  const buf = Buffer.from(String(line), 'utf8');
  if (buf.length <= 75) return String(line);

  const parts = [];
  let offset = 0;
  let first = true;
  while (offset < buf.length) {
    const limit = first ? 75 : 74;
    let end = Math.min(offset + limit, buf.length);
    while (end > offset && end < buf.length && (buf[end] & 0xc0) === 0x80) end -= 1;
    if (end === offset) end = Math.min(offset + limit, buf.length);
    const chunk = buf.subarray(offset, end).toString('utf8');
    parts.push(first ? chunk : ` ${chunk}`);
    first = false;
    offset = end;
  }
  return parts.join('\r\n');
}

export function isoToIcalDate(iso) {
  const value = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return value.replace(/-/g, '');
}

export function addDaysIso(iso, days) {
  const value = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function formatDtstamp(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const stamp = Number.isNaN(d.getTime()) ? new Date() : d;
  return stamp.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function looksLikeContact(value) {
  const text = String(value || '');
  return EMAIL_RE.test(text) || PHONE_RE.test(text);
}

function safeFirstName(booking) {
  const raw = booking?.guests?.first_name ?? booking?.guest_first ?? booking?.first_name ?? '';
  const name = String(raw).trim();
  if (!name || name === '—' || looksLikeContact(name)) return '';
  return name;
}

function bookingSource(booking) {
  const source = String(booking?.booking_source || 'direct').trim().toLowerCase();
  return source || 'direct';
}

function bookingCode(booking) {
  return String(booking?.confirmation_id || booking?.request_id || '').trim();
}

export function bookingSummary(booking) {
  const first = safeFirstName(booking);
  if (first) return `GG: ${first}`;
  return `GG Stay (${bookingSource(booking)})`;
}

export function bookingDescription(booking) {
  const parts = [];
  const code = bookingCode(booking);
  if (code && !looksLikeContact(code)) parts.push(`Booking ${code}`);
  parts.push(`Source: ${bookingSource(booking)}`);
  const status = String(booking?.status || '').trim().toLowerCase();
  if (status) parts.push(`Status: ${status}`);
  return parts.join('\n');
}

export function blockSummary(block) {
  const label = String(block?.label || '').trim();
  if (!label || looksLikeContact(label)) return 'GG: Blocked';
  return `GG: Blocked — ${label}`;
}

export function blockDescription(block) {
  const label = String(block?.label || '').trim();
  if (label && !looksLikeContact(label)) return label;
  return 'Blocked dates';
}

function veventLines({ uid, dtstamp, dtStart, dtEnd, summary, description }) {
  return [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${dtStart}`,
    `DTEND;VALUE=DATE:${dtEnd}`,
    `SUMMARY:${escapeIcalText(summary)}`,
    `DESCRIPTION:${escapeIcalText(description)}`,
    'END:VEVENT',
  ];
}

function bookingEvent(booking, dtstamp) {
  if (!booking?.id || !isActiveIcalBooking(booking)) return null;
  const start = isoToIcalDate(booking.check_in_date);
  // Checkout is already exclusive for occupancy, which matches RFC 5545 all-day DTEND.
  const end = isoToIcalDate(booking.check_out_date);
  if (!start || !end || end <= start) return null;
  return veventLines({
    uid: `booking-${booking.id}@${ICAL_UID_DOMAIN}`,
    dtstamp,
    dtStart: start,
    dtEnd: end,
    summary: bookingSummary(booking),
    description: bookingDescription(booking),
  });
}

function blockEvent(block, dtstamp) {
  if (!block?.id) return null;
  const startIso = String(block.start_date || '').slice(0, 10);
  const endIso = String(block.end_date || '').slice(0, 10);
  const start = isoToIcalDate(startIso);
  // pricing_overrides.end_date is inclusive; all-day DTEND is exclusive.
  const exclusiveEnd = addDaysIso(endIso, 1);
  const end = isoToIcalDate(exclusiveEnd);
  if (!start || !end || end <= start) return null;
  return veventLines({
    uid: `block-${block.id}@${ICAL_UID_DOMAIN}`,
    dtstamp,
    dtStart: start,
    dtEnd: end,
    summary: blockSummary(block),
    description: blockDescription(block),
  });
}

export function buildIcalCalendar({ bookings = [], blocks = [], now = new Date() } = {}) {
  const dtstamp = formatDtstamp(now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${ICAL_PRODID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${ICAL_CALNAME}`,
  ];

  for (const booking of bookings) {
    const event = bookingEvent(booking, dtstamp);
    if (event) lines.push(...event);
  }
  for (const block of blocks) {
    if (block && block.is_blocked === false) continue;
    const event = blockEvent(block, dtstamp);
    if (event) lines.push(...event);
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcalLine).join('\r\n')}\r\n`;
}

export function readIcalToken(req) {
  const query = req?.query?.token;
  if (typeof query === 'string') return query;
  if (Array.isArray(query) && typeof query[0] === 'string') return query[0];
  return '';
}

export function isIcalFeedRequest(req) {
  const feed = req?.query?.feed;
  if (feed === 'ical' || (Array.isArray(feed) && feed[0] === 'ical')) return true;
  const url = String(req?.url || '');
  return url.includes('/api/ical') || url.includes('/api/calendar.ics');
}

async function loadFeedRows() {
  const [booked, blocked] = await Promise.all([
    supabase
      .from('bookings')
      .select('id, status, check_in_date, check_out_date, booking_source, request_id, confirmation_id, guests(first_name)')
      .in('status', ICAL_ACTIVE_STATUSES),
    supabase
      .from('pricing_overrides')
      .select('id, label, start_date, end_date, is_blocked')
      .eq('is_blocked', true),
  ]);

  if (booked.error) throw booked.error;
  if (blocked.error) throw blocked.error;

  return {
    bookings: booked.data || [],
    blocks: blocked.data || [],
  };
}

export async function handleIcalFeed(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const expected = process.env.GG_ICAL_TOKEN;
  if (!icalTokenMatches(readIcalToken(req), expected)) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }

  try {
    const { bookings, blocks } = await loadFeedRows();
    const body = buildIcalCalendar({ bookings, blocks });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    if (req.method === 'HEAD') return res.status(200).end();
    return res.status(200).send(body);
  } catch (err) {
    console.error('[ical] feed failed:', err?.message || err);
    return res.status(500).json({ error: 'Unable to build the calendar feed.' });
  }
}
