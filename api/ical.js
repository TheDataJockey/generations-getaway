/**
 * FILE: api/ical.js
 * ENDPOINT: GET /api/ical?token=...
 *           GET /api/calendar.ics?token=...  (rewrite in vercel.json)
 * USED BY: Kyle — subscribe in Calendito or another calendar app
 * ============================================================
 * PURPOSE:
 *   Private iCalendar feed of Generations Getaway stays and
 *   blocked dates. Calendar apps poll this URL; they cannot send
 *   an admin session, so the feed is protected by GG_ICAL_TOKEN.
 *
 * SECURITY:
 *   GG_ICAL_TOKEN must be set. A missing env var or a wrong token
 *   returns 401 and never queries the database. The token is
 *   compared in constant time.
 *
 * WHAT IS INCLUDED:
 *   Bookings in the same statuses the admin calendar shows
 *   (inquiry through completed). Cancelled / declined stays are
 *   omitted. Manual blocks come from pricing_overrides.is_blocked.
 *
 * PRIVACY:
 *   Guest email, phone, street address, payment amounts, and door
 *   codes are never selected and never written into the feed.
 *
 * DATABASE TABLES USED:
 *   - bookings
 *   - guests (first_name only)
 *   - pricing_overrides
 */

import { supabase } from './_lib/supabase.js';
import {
  ICAL_ACTIVE_STATUSES,
  buildIcalCalendar,
  icalTokenMatches,
  readIcalToken,
} from './_lib/ical.js';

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

export default async function handler(req, res) {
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
