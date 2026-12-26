/**
 * FILE: api/guest-auth.js
 * ENDPOINT: POST /api/guest-auth
 * USED BY: Guest Portal (welcome.html)
 * ============================================================
 * PURPOSE:
 *   Authenticates guests trying to log into the Guest Portal.
 *   Also handles reservation modification and cancellation
 *   requests submitted by guests.
 *
 * HOW GUEST LOGIN WORKS:
 *   1. Guest enters last name and 4-digit PIN
 *   2. Looks up guest by last name (must be is_active=true)
 *   3. Compares PIN using a secure timing-safe method
 *   4. If correct: returns guest data, booking details, and
 *      a session token stored only in the guest's browser
 *   5. If wrong: increments failed attempts and applies
 *      progressive lockouts (2 min, 15 min, 60 min)
 *
 * SECURITY FEATURES:
 *   - Only guests with is_active=true can log in
 *   - Max 20 attempts per IP address per hour
 *   - Timing-safe PIN comparison prevents timing attacks
 *   - Account locks after repeated wrong PINs
 *
 * ALSO HANDLES:
 *   action='reservation_request' - Guest submits a date change,
 *     guest count change, checkout change, or cancellation.
 *     Creates a record in reservation_requests and emails Kyle.
 *   action='get_requests' - Returns the guest's pending requests
 *     to show in the My Reservation tab.
 *   action='get_stay_feedback' / 'save_stay_feedback' - Read or
 *     save the signed-in guest's Checkout-tab stay ratings.
 *
 * DATABASE TABLES USED:
 *   - guests, bookings, reservation_requests, stay_feedback,
 *     audit_logs, visitor_logs, portal_sign_in_attempts
 */

import crypto from 'crypto';
import { supabase } from './_lib/supabase.js';
import { setCors } from './_lib/cors.js';
import { makeGuestToken, verifyGuestToken } from './_lib/guest-session.js';
import { isDeliverableGuestEmail } from './_lib/airbnb.js';
import { applyEmailSafety } from './_lib/email.js';
import {
  STAY_FEEDBACK_SETUP_MESSAGE,
  averageScore,
  parseStayFeedbackInput,
  stayFeedbackTableMissing,
} from './_lib/stay-feedback.js';

// ── Supabase admin client (service role — server only) ──

// ── Lockout thresholds ──
const LOCKOUT_RULES = [
  { attempts: 3,  lockoutMinutes: 2  },
  { attempts: 5,  lockoutMinutes: 15 },
  { attempts: 10, lockoutMinutes: 60 },
];

// ── Max attempts before permanent lock ──
const HARD_LOCK_ATTEMPTS = 15;

function clipText(value, max) {
  if (value == null) return null;
  const s = String(value).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  return s ? s.slice(0, max) : null;
}

/**
 * Record a portal sign-in attempt. Never stores the PIN.
 * A missing table (migration not applied yet) must not block login.
 */
async function recordPortalSignIn({
  success, failure_reason, guest, attempted_last_name, booking, ip, userAgent,
}) {
  try {
    let bookingId = booking?.id || null;
    let reservation = booking?.confirmation_id || booking?.request_id || null;
    if (guest?.id && !reservation) {
      const { data } = await supabase
        .from('bookings')
        .select('id, confirmation_id, request_id')
        .eq('guest_id', guest.id)
        .in('status', ['confirmed', 'paid', 'checked_in', 'completed'])
        .order('check_in_date', { ascending: false })
        .limit(1)
        .maybeSingle();
      bookingId = data?.id || null;
      reservation = data?.confirmation_id || data?.request_id || null;
    }
    const guestName = guest
      ? clipText([guest.first_name, guest.last_name].filter(Boolean).join(' '), 160)
      : null;
    let customerNumber = guest?.customer_number || null;
    if (guest?.id && !customerNumber) {
      const { data: numRow, error: numErr } = await supabase
        .from('guests')
        .select('customer_number')
        .eq('id', guest.id)
        .maybeSingle();
      if (!numErr) customerNumber = numRow?.customer_number || null;
    }
    const signinRow = {
      success: !!success,
      failure_reason: success ? null : (failure_reason || null),
      guest_id: guest?.id || null,
      customer_number: clipText(customerNumber, 20),
      guest_name: guestName,
      attempted_last_name: clipText(attempted_last_name || guest?.last_name, 80),
      booking_id: bookingId,
      reservation_number: clipText(reservation, 40),
      ip_address: clipText(ip, 64),
      user_agent: clipText(userAgent, 400),
    };
    let { error } = await supabase.from('portal_sign_in_attempts').insert(signinRow);
    if (error && /customer_number/i.test(error.message || '')) {
      delete signinRow.customer_number;
      ({ error } = await supabase.from('portal_sign_in_attempts').insert(signinRow));
    }
    if (error) console.warn('[guest-auth] sign-in log not saved:', error.message);
  } catch (err) {
    console.warn('[guest-auth] sign-in log threw:', err.message);
  }
}



// ── Get requests handler ──
async function handleGetRequests(req, res, supabase) {
  const { session_token, booking_id } = req.body;
  if (!session_token || !booking_id) return res.status(400).json({ error: 'Missing parameters.' });

  // Without this, any string plus a booking id returned that booking's
  // request history — including another guest's.
  const sessionGuestId = verifyGuestToken(session_token);
  if (!sessionGuestId) {
    return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
  }

  const { data: owns } = await supabase
    .from('bookings')
    .select('id')
    .eq('id', booking_id)
    .eq('guest_id', sessionGuestId)
    .maybeSingle();
  if (!owns) {
    return res.status(403).json({ error: 'That reservation is not on your account.' });
  }

  const { data: requests } = await supabase
    .from('reservation_requests')
    .select('id, request_number, request_type, status, requested_details, guest_notes, admin_notes, created_at, resolved_at')
    .eq('booking_id', booking_id)
    .order('created_at', { ascending: false });

  return res.status(200).json({ requests: requests || [] });
}

const STAY_FEEDBACK_SELECT =
  'id, booking_id, guest_id, ease_rating, experience_rating, cleanliness_rating, comments, created_at, updated_at';

async function resolveStayFeedbackBooking(guestId, bookingId) {
  if (bookingId) {
    const { data, error } = await supabase
      .from('bookings')
      .select('id, guest_id, check_in_date, check_out_date, status')
      .eq('id', bookingId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return { error: 'Booking not found.', status: 404 };
    if (String(data.guest_id) !== String(guestId)) {
      return { error: 'That reservation is not on your account.', status: 403 };
    }
    return { booking: data };
  }

  const { data, error } = await supabase
    .from('bookings')
    .select('id, guest_id, check_in_date, check_out_date, status')
    .eq('guest_id', guestId)
    .in('status', ['confirmed', 'completed'])
    .order('check_in_date', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { error: 'No current reservation found for stay feedback.', status: 404 };
  return { booking: data };
}

function publicStayFeedback(row) {
  if (!row) return null;
  return {
    ease_rating: row.ease_rating,
    experience_rating: row.experience_rating,
    cleanliness_rating: row.cleanliness_rating,
    comments: row.comments || '',
    average: averageScore(row),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function handleStayFeedback(req, res) {
  try {
    const body = req.body || {};
    const guestId = verifyGuestToken(body.session_token);
    if (!guestId) {
      return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    }

    const resolved = await resolveStayFeedbackBooking(guestId, body.booking_id || null);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const booking = resolved.booking;

    if (body.action === 'get_stay_feedback') {
      const { data, error } = await supabase
        .from('stay_feedback')
        .select(STAY_FEEDBACK_SELECT)
        .eq('booking_id', booking.id)
        .maybeSingle();
      if (stayFeedbackTableMissing(error)) {
        return res.status(503).json({ error: STAY_FEEDBACK_SETUP_MESSAGE, setup_required: true });
      }
      if (error) throw error;
      return res.status(200).json({
        feedback: publicStayFeedback(data),
        booking_id: booking.id,
      });
    }

    const parsed = parseStayFeedbackInput(body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const now = new Date().toISOString();
    const { data: existing, error: existingError } = await supabase
      .from('stay_feedback')
      .select('id')
      .eq('booking_id', booking.id)
      .maybeSingle();
    if (stayFeedbackTableMissing(existingError)) {
      return res.status(503).json({ error: STAY_FEEDBACK_SETUP_MESSAGE, setup_required: true });
    }
    if (existingError) throw existingError;

    const row = {
      guest_id: guestId,
      booking_id: booking.id,
      ease_rating: parsed.ease_rating,
      experience_rating: parsed.experience_rating,
      cleanliness_rating: parsed.cleanliness_rating,
      comments: parsed.comments,
      updated_at: now,
    };

    let saved;
    if (existing?.id) {
      const { data, error } = await supabase
        .from('stay_feedback')
        .update(row)
        .eq('id', existing.id)
        .eq('booking_id', booking.id)
        .select(STAY_FEEDBACK_SELECT)
        .single();
      if (error) throw error;
      saved = data;
    } else {
      const { data, error } = await supabase
        .from('stay_feedback')
        .insert(row)
        .select(STAY_FEEDBACK_SELECT)
        .single();
      if (error) {
        if (error.code === '23505') {
          const retry = await supabase
            .from('stay_feedback')
            .update(row)
            .eq('booking_id', booking.id)
            .select(STAY_FEEDBACK_SELECT)
            .single();
          if (retry.error) throw retry.error;
          saved = retry.data;
        } else {
          throw error;
        }
      } else {
        saved = data;
      }
    }

    return res.status(200).json({
      success: true,
      updated: !!existing?.id,
      feedback: publicStayFeedback(saved),
      message: existing?.id
        ? 'Your stay feedback was updated. Thank you.'
        : 'Thank you — your stay feedback was saved.',
    });
  } catch (err) {
    console.error('[guest-auth/stay-feedback]', err.message);
    return res.status(500).json({ error: 'Could not save stay feedback. Please try again.' });
  }
}

// ── Reservation request handler ──
async function handleReservationRequest(req, res, supabase) {
  const { session_token, booking_id, guest_name, request_type, subject, details } = req.body;

  // Validate the session token properly. Presence alone used to be
  // enough, so any string plus a booking id was accepted.
  const sessionGuestId = verifyGuestToken(session_token);
  if (!sessionGuestId) {
    return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
  }

  const { data: booking } = await supabase
    .from('bookings')
    .select('id, check_in_date, check_out_date, guest_id, guests(first_name, last_name, email)')
    .eq('id', booking_id)
    .in('status', ['confirmed', 'completed'])
    .maybeSingle();

  if (!booking) return res.status(404).json({ error: 'Booking not found.' });

  // The booking must belong to the signed-in guest.
  if (String(booking.guest_id) !== String(sessionGuestId)) {
    return res.status(403).json({ error: 'That reservation is not on your account.' });
  }

  const guest = booking.guests;
  const fmt   = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month:'long', day:'numeric', year:'numeric' });

  // Build email body
  let detailsHtml = '';
  if (request_type === 'dates') {
    detailsHtml = `
      <div style="margin:0 0 8px;"><strong>New Check-In:</strong> ${fmt(details.new_check_in)}</div>
      <div style="margin:0 0 8px;"><strong>New Check-Out:</strong> ${fmt(details.new_check_out)}</div>
      ${details.notes ? `<div><strong>Notes:</strong> ${details.notes}</div>` : ''}`;
  } else if (request_type === 'guests') {
    detailsHtml = `
      <div style="margin:0 0 8px;"><strong>New Guest Count:</strong> ${details.new_num_guests}</div>
      ${details.notes ? `<div><strong>Notes:</strong> ${details.notes}</div>` : ''}`;
  } else if (request_type === 'checkout') {
    detailsHtml = `
      <div style="margin:0 0 8px;"><strong>Type:</strong> ${details.checkout_type === 'early' ? 'Early Checkout' : 'Late Checkout'}</div>
      ${details.notes ? `<div><strong>Notes:</strong> ${details.notes}</div>` : ''}`;
  } else if (request_type === 'cancel') {
    detailsHtml = details.reason
      ? `<div><strong>Reason:</strong> ${details.reason}</div>`
      : `<div>No reason provided.</div>`;
  }

  // Send email via Resend
  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  // This call talks to Resend directly, so it gets the same
  // non-production guard as api/_lib/email.js.
  const _safe = applyEmailSafety({
    to: 'kyle@generationsgetawayfl.com',
    subject: `🔔 Guest Request: ${subject} — ${guest_name}`,
  });
  if (!_safe) console.warn('[email] Non-production and EMAIL_OVERRIDE_TO is unset or not Kyle — email suppressed');
  if (RESEND_API_KEY && _safe) {
    await fetch('https://api.resend.com/emails', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${RESEND_API_KEY}` },
      body: JSON.stringify({
        from:    'Generations Getaway LLC <bookings@generationsgetawayfl.com>',
        to:      _safe.to,
        subject: _safe.subject,
        html: `
          <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;background:#1B2A4A;color:#A8C4E0;padding:32px;border-radius:8px;">
            <h2 style="color:#F4F7FB;font-weight:300;margin-bottom:4px;">Guest Reservation Request</h2>
            <p style="color:#7A90AE;font-size:12px;margin-bottom:24px;text-transform:uppercase;letter-spacing:0.15em;">${subject}</p>
            <div style="background:rgba(13,27,46,0.6);border:1px solid rgba(91,141,217,0.2);border-radius:6px;padding:20px;margin-bottom:20px;">
              <div style="margin-bottom:8px;"><strong style="color:#F4F7FB;">Guest:</strong> ${guest.first_name} ${guest.last_name}</div>
              <div style="margin-bottom:8px;"><strong style="color:#F4F7FB;">Email:</strong> ${guest.email || 'N/A'}</div>
              <div style="margin-bottom:8px;"><strong style="color:#F4F7FB;">Current Check-In:</strong> ${fmt(booking.check_in_date)}</div>
              <div><strong style="color:#F4F7FB;">Current Check-Out:</strong> ${fmt(booking.check_out_date)}</div>
            </div>
            <div style="background:rgba(13,27,46,0.6);border:1px solid rgba(91,141,217,0.2);border-radius:6px;padding:20px;margin-bottom:24px;">
              <p style="color:#7A90AE;font-size:11px;text-transform:uppercase;letter-spacing:0.15em;margin-bottom:12px;">Request Details</p>
              ${detailsHtml}
            </div>
            <a href="https://www.generationsgetawayfl.com/admin/dashboard.html"
              style="display:inline-block;background:#2E5FA3;color:#fff;text-decoration:none;padding:12px 24px;border-radius:4px;font-size:12px;letter-spacing:0.1em;text-transform:uppercase;">
              Review in Dashboard
            </a>
          </div>`,
      }),
    });
  }

  // Insert into reservation_requests table
  const { data: reqRow, error: reqError } = await supabase
    .from('reservation_requests')
    .insert({
      booking_id:        booking_id,
      guest_id:          booking.guest_id,
      request_type:      request_type,
      status:            'pending',
      requested_details: details,
      guest_notes:       details.notes || null,
    })
    .select('request_number')
    .single();

  if (reqError) {
    console.error('[guest-auth/reservation_request] Insert error:', reqError.message);
    return res.status(500).json({ error: 'Failed to submit request. Please try again.' });
  }

  return res.status(200).json({ success: true, request_number: reqRow.request_number });
}

export default async function handler(req, res) {
  setCors(req, res);

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST')    return res.status(405).json({ error: 'Method not allowed.' });

  // ── Route reservation requests separately ──
  if (req.body?.action === 'reservation_request') {
    return handleReservationRequest(req, res, supabase);
  }
  if (req.body?.action === 'get_requests') {
    return handleGetRequests(req, res, supabase);
  }
  if (req.body?.action === 'verify_activation') {
    return handleVerifyActivation(req, res);
  }
  if (req.body?.action === 'create_account') {
    return handleCreateAccount(req, res);
  }
  if (req.body?.action === 'resend_activation') {
    return handleResendActivation(req, res);
  }
  if (req.body?.action === 'cancellation_request') {
    return handleCancellationRequest(req, res);
  }
  if (req.body?.action === 'get_stay_feedback' || req.body?.action === 'save_stay_feedback') {
    return handleStayFeedback(req, res);
  }

  // ── IP-level rate limit: max 20 attempts per hour ──
  const ip         = req.headers['x-forwarded-for']?.split(',')[0] || 'unknown';
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  const { count: ipCount } = await supabase
    .from('visitor_logs')
    .select('*', { count: 'exact', head: true })
    .eq('ip_address', ip)
    .eq('page_visited', '/api/guest-auth')
    .gte('created_at', oneHourAgo);

  if (ipCount >= 20) {
    await recordPortalSignIn({
      success: false,
      failure_reason: 'rate_limited',
      attempted_last_name: req.body?.last_name,
      ip,
      userAgent: req.headers['user-agent'],
    });
    return res.status(429).json({
      error: 'Too many login attempts from this device. Please try again later.'
    });
  }

  // ── Log this attempt ──
  await supabase.from('visitor_logs').insert({
    ip_address:   ip,
    page_visited: '/api/guest-auth',
    user_agent:   req.headers['user-agent'] || null,
  });

  try {
    const { last_name, pin } = req.body;

    // ── Basic input validation ──
    if (!last_name?.trim() || !pin) {
      await recordPortalSignIn({
        success: false, failure_reason: 'invalid_input',
        attempted_last_name: last_name, ip, userAgent: req.headers['user-agent'],
      });
      return res.status(400).json({ error: 'Last name and PIN are required.' });
    }

    if (!/^\d{4}$/.test(pin)) {
      await recordPortalSignIn({
        success: false, failure_reason: 'invalid_input',
        attempted_last_name: last_name, ip, userAgent: req.headers['user-agent'],
      });
      return res.status(400).json({ error: 'PIN must be exactly 4 digits.' });
    }

    // ── Find guest by last name (case-insensitive) ──
    const { data: guests, error: findError } = await supabase
      .from('guests')
      .select(`
        id, first_name, last_name, email,
        pin_code, pin_expires_at, door_pin,
        failed_pin_attempts, locked_until,
        is_active, is_blacklisted
      `)
      .ilike('last_name', last_name.trim())
      .eq('is_active', true)
      .limit(5);

    if (findError) throw new Error('Database error during guest lookup.');

    // ── No guest found — return generic error (don't reveal if last name exists) ──
    if (!guests || guests.length === 0) {
      await recordPortalSignIn({
        success: false, failure_reason: 'unknown_guest',
        attempted_last_name: last_name, ip, userAgent: req.headers['user-agent'],
      });
      return res.status(401).json({ error: 'Last name or PIN is incorrect.' });
    }

    // ── Find the guest whose PIN matches ──
    let matchedGuest = null;

    for (const guest of guests) {
      if (!guest.pin_code) continue;

      // Timing-safe PIN comparison
      const inputBuf  = Buffer.from(pin.padEnd(64));
      const storedBuf = Buffer.from(guest.pin_code.padEnd(64));

      if (
        inputBuf.length === storedBuf.length &&
        crypto.timingSafeEqual(inputBuf, storedBuf)
      ) {
        matchedGuest = guest;
        break;
      }
    }

    if (!matchedGuest) {
      // ── Increment failed attempts on first matching last name guest ──
      const targetGuest = guests[0];
      const newAttempts = (targetGuest.failed_pin_attempts || 0) + 1;

      // Determine lockout
      const lockoutRule = [...LOCKOUT_RULES]
        .reverse()
        .find(r => newAttempts >= r.attempts);

      const lockedUntil = lockoutRule
        ? new Date(Date.now() + lockoutRule.lockoutMinutes * 60 * 1000).toISOString()
        : null;

      await supabase
        .from('guests')
        .update({
          failed_pin_attempts: newAttempts,
          locked_until:        lockedUntil,
        })
        .eq('id', targetGuest.id);

      // ── Notify admin after hard lock threshold ──
      if (newAttempts >= HARD_LOCK_ATTEMPTS) {
        // TODO Phase 8: Send admin alert email
        console.warn(`[SECURITY] Guest ${targetGuest.id} reached ${newAttempts} failed PIN attempts from IP ${ip}`);
      }

      // Several people can share a last name. Only attach the attempt
      // to a guest when exactly one active record matched, so a wrong
      // PIN is not written against the wrong person.
      await recordPortalSignIn({
        success: false,
        failure_reason: 'bad_pin',
        guest: guests.length === 1 ? targetGuest : null,
        attempted_last_name: last_name,
        ip,
        userAgent: req.headers['user-agent'],
      });
      return res.status(401).json({ error: 'Last name or PIN is incorrect.' });
    }

    // ── Check if account is locked ──
    if (matchedGuest.is_blacklisted) {
      await recordPortalSignIn({
        success: false, failure_reason: 'blacklisted', guest: matchedGuest,
        attempted_last_name: last_name, ip, userAgent: req.headers['user-agent'],
      });
      return res.status(423).json({
        error: 'This account has been locked. Please contact Generations Getaway LLC.'
      });
    }

    if (matchedGuest.locked_until && new Date(matchedGuest.locked_until) > new Date()) {
      const remaining = Math.ceil(
        (new Date(matchedGuest.locked_until) - Date.now()) / 60000
      );
      await recordPortalSignIn({
        success: false, failure_reason: 'locked', guest: matchedGuest,
        attempted_last_name: last_name, ip, userAgent: req.headers['user-agent'],
      });
      return res.status(423).json({
        error: `Account temporarily locked. Please try again in ${remaining} minute${remaining !== 1 ? 's' : ''}.`
      });
    }

    // ── Check PIN expiry ──
    if (matchedGuest.pin_expires_at && new Date(matchedGuest.pin_expires_at) < new Date()) {
      await recordPortalSignIn({
        success: false, failure_reason: 'pin_expired', guest: matchedGuest,
        attempted_last_name: last_name, ip, userAgent: req.headers['user-agent'],
      });
      return res.status(401).json({
        error: 'Your access PIN has expired. Please contact Generations Getaway LLC.'
      });
    }

    // ── Successful login — reset failed attempts ──
    await supabase
      .from('guests')
      .update({
        failed_pin_attempts: 0,
        locked_until:        null,
      })
      .eq('id', matchedGuest.id);

    // ── Fetch current booking for this guest ──
    const { data: booking } = await supabase
      .from('bookings')
      .select('id, confirmation_id, request_id, check_in_date, check_out_date, yale_pin_code, num_nights, num_guests, welcome_note, payment_method, payment_status, total_amount, amount_received, balance_due, nightly_rate')
      .eq('guest_id', matchedGuest.id)
      .in('status', ['confirmed', 'completed'])
      .order('check_in_date', { ascending: false })
      .limit(1)
      .maybeSingle();

    // ── Generate a signed, verifiable session token ──
    // The previous token was an HMAC over id:timestamp that was never
    // stored and never checked, so any non-empty string was accepted as
    // authentication. This one carries the guest id and an expiry inside
    // it, signed, so it can be verified without a database lookup.
    const token = makeGuestToken(matchedGuest.id);
    if (!token) {
      console.error('[guest-auth] No guest token secret is configured');
      return res.status(500).json({ error: 'Sign-in is unavailable right now. Please try again shortly.' });
    }

    // ── Log the successful login ──
    // audit_logs keeps the historical row. portal_sign_in_attempts is
    // what the admin sign-in page reads, including the reservation.
    await supabase.from('audit_logs').insert({
      action:     'login',
      table_name: 'guests',
      record_id:  matchedGuest.id,
      ip_address: ip,
      user_agent: req.headers['user-agent'] || null,
    });
    await recordPortalSignIn({
      success: true,
      guest: matchedGuest,
      booking,
      attempted_last_name: last_name,
      ip,
      userAgent: req.headers['user-agent'],
    });

    // ── Return safe guest data (no full PIN, no customer number) ──
    // GG-C numbers are admin-only. This object is what the portal shows.
    // ── Fetch all bookings for this guest (for stay history) ──
    const { data: allBookings } = await supabase
      .from('bookings')
      .select(`
        id, check_in_date, check_out_date, num_nights, num_guests,
        status, booking_source,
        payment_method, payment_status,
        total_amount, amount_received, balance_due,
        nightly_rate, created_at
      `)
      .eq('guest_id', matchedGuest.id)
      .in('status', ['confirmed', 'completed'])
      .order('check_in_date', { ascending: false });

    // Separate current booking from past stays
    const todayStr  = new Date().toISOString().split('T')[0];
    const pastStays = (allBookings || []).filter(b =>
      b.check_out_date < todayStr && b.id !== booking?.id
    );

    return res.status(200).json({
      success: true,
      token,
      guest: {
        id:             matchedGuest.id,
        first_name:     matchedGuest.first_name,
        last_name:      matchedGuest.last_name,
        email:          matchedGuest.email,
        check_in_date:  booking?.check_in_date  || null,
        check_out_date: booking?.check_out_date || null,
        // The door code moved to the guest. The key stays yale_pin_code
        // because welcome.html reads that name — renaming it here would
        // blank the PIN on the portal until the page shipped too.
        yale_pin_code:  matchedGuest.door_pin || booking?.yale_pin_code || null,
        num_nights:     booking?.num_nights     || null,
        num_guests:     booking?.num_guests     || null,
        welcome_note:   booking?.welcome_note   || null,
        booking_id:     booking?.id             || null,
        payment_method: booking?.payment_method || null,
        payment_status: booking?.payment_status || null,
        total_amount:   booking?.total_amount   || null,
        amount_received:booking?.amount_received|| null,
        balance_due:    booking?.balance_due    || null,
        nightly_rate:   booking?.nightly_rate   || null,
        past_stays:     pastStays,
      },
      // Property details are returned ONLY here, after a PIN has been
      // verified. They used to be hardcoded in welcome.html, which is a
      // public file — the WiFi password was readable via View Source.
      property: await getPropertyInfo(),
    });

  } catch (err) {
    console.error('[/api/guest-auth]', err.message);
    return res.status(500).json({
      error: 'An unexpected error occurred. Please try again.'
    });
  }
}

// Property details shown in the guest handbook. Returned only to an
// authenticated guest, never rendered into the public HTML.
async function getPropertyInfo() {
  try {
    const { data } = await supabase
      .from('system_settings')
      .select('wifi_ssid, wifi_password, property_address')
      .eq('id', 1)
      .single();
    return {
      wifi_ssid:     data?.wifi_ssid     || null,
      wifi_password: data?.wifi_password || null,
      address:       data?.property_address || null,
    };
  } catch (err) {
    console.error('[guest-auth] property info failed:', err.message);
    return { wifi_ssid: null, wifi_password: null, address: null };
  }
}

// Read the account-security settings. Defaults are the SAFE option, so
// a missing table or failed read never opens the gate by accident.
async function getSecuritySettings() {
  try {
    const { data } = await supabase
      .from('system_settings')
      .select('require_deposit_for_account, allow_guest_account_creation')
      .eq('id', 1)
      .single();
    return {
      require_deposit_for_account: data?.require_deposit_for_account !== false,
      allow_guest_account_creation: data?.allow_guest_account_creation !== false,
    };
  } catch {
    return { require_deposit_for_account: true, allow_guest_account_creation: true };
  }
}

/* ════════════════════════════════════════════════════════════
   GUEST ACCOUNT SETUP
   After the deposit is paid the guest is emailed a link. They
   confirm who they are with their last name and the request ID
   from that email, then choose their own 4-digit PIN.
   ════════════════════════════════════════════════════════════ */

// Look up the booking behind an activation token, so the page can
// greet the guest by name before asking them to set a PIN.
async function handleVerifyActivation(req, res) {
  const settings = await getSecuritySettings();
  if (!settings.allow_guest_account_creation) {
    return res.status(403).json({
      error: 'Online account setup is currently unavailable. Please contact us directly.',
    });
  }

  const token = (req.body?.token || '').trim();
  if (!token || token.length < 20) {
    return res.status(400).json({ error: 'That link is not valid.' });
  }

  const { data: guest } = await supabase
    .from('guests')
    .select('id, first_name, last_name, activation_expires_at, activated_at')
    .eq('activation_token', token)
    .single();

  if (!guest) {
    return res.status(404).json({ error: 'That link is not valid or has already been used.' });
  }
  if (guest.activated_at) {
    return res.status(409).json({
      error: 'This account has already been set up. Use your last name and PIN to sign in.',
      already_active: true,
    });
  }
  if (guest.activation_expires_at && new Date(guest.activation_expires_at) < new Date()) {
    return res.status(410).json({ error: 'That link has expired. Please contact us for a new one.' });
  }

  // Only the first name — never confirm the last name, since that is
  // one of the two things the guest must supply to prove who they are.
  return res.status(200).json({ ok: true, first_name: guest.first_name });
}

async function handleCreateAccount(req, res) {
  const settings0 = await getSecuritySettings();
  if (!settings0.allow_guest_account_creation) {
    return res.status(403).json({
      error: 'Online account setup is currently unavailable. Please contact us directly.',
    });
  }

  const token     = (req.body?.token || '').trim();
  const lastName  = (req.body?.last_name || '').trim();
  const reference = (req.body?.reference || '').trim().toUpperCase();
  const pin       = (req.body?.pin || '').trim();
  const confirm   = (req.body?.pin_confirm || '').trim();

  if (!token)            return res.status(400).json({ error: 'That link is not valid.' });
  if (!lastName)         return res.status(400).json({ error: 'Enter your last name.' });
  if (!reference)        return res.status(400).json({ error: 'Enter the reference from your email.' });
  if (!/^\d{4}$/.test(pin)) {
    return res.status(400).json({ error: 'Your PIN must be exactly 4 digits.' });
  }
  if (pin !== confirm)   return res.status(400).json({ error: 'The two PINs do not match.' });

  // Reject PINs that are trivially guessable at a front door.
  const WEAK = ['0000','1111','2222','3333','4444','5555','6666','7777','8888','9999',
                '1234','4321','1212','2580','0123'];
  if (WEAK.includes(pin)) {
    return res.status(400).json({
      error: 'Please choose a less predictable PIN — this opens the front door.',
    });
  }

  const { data: guest } = await supabase
    .from('guests')
    .select('id, first_name, last_name, activation_expires_at, activated_at')
    .eq('activation_token', token)
    .single();

  if (!guest) return res.status(404).json({ error: 'That link is not valid or has already been used.' });
  if (guest.activated_at) {
    return res.status(409).json({ error: 'This account has already been set up.' });
  }
  if (guest.activation_expires_at && new Date(guest.activation_expires_at) < new Date()) {
    return res.status(410).json({ error: 'That link has expired. Please contact us for a new one.' });
  }

  // Identity check: last name plus a reference from their own email.
  if (guest.last_name?.trim().toLowerCase() !== lastName.toLowerCase()) {
    return res.status(401).json({ error: 'Those details do not match our records.' });
  }

  const { data: booking } = await supabase
    .from('bookings')
    .select('id, request_id, confirmation_id, status, payment_status, ' +
            'deposit_paid_at, amount_received, check_in_date, check_out_date')
    .eq('guest_id', guest.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .single();

  if (!booking) {
    return res.status(401).json({ error: 'Those details do not match our records.' });
  }

  // ── Gate: only a CONFIRMED reservation may create an account ──
  // The reference must be the GG-RES confirmation number. A GG-REQ
  // request ID is issued to every enquiry, including ones that were
  // declined, so accepting it would let a stranger who was turned away
  // set a PIN that opens the front door.
  if (!booking.confirmation_id) {
    return res.status(403).json({
      error: 'This reservation is not confirmed yet. Account setup opens once ' +
             'your booking is confirmed and your deposit is received.',
    });
  }

  if (reference !== booking.confirmation_id.toUpperCase()) {
    return res.status(401).json({ error: 'Those details do not match our records.' });
  }

  // ── Gate: deposit must be received (configurable) ──
  const settings = await getSecuritySettings();
  if (settings.require_deposit_for_account) {
    const paid = !!booking.deposit_paid_at ||
                 booking.payment_status === 'paid' ||
                 Number(booking.amount_received || 0) > 0;
    if (!paid) {
      return res.status(403).json({
        error: 'Account setup opens once your deposit has been received. ' +
               'Please complete your payment first.',
      });
    }
  }

  if (!['confirmed', 'paid', 'checked_in', 'completed'].includes(booking.status)) {
    return res.status(403).json({
      error: 'This reservation is no longer active. Please contact us.',
    });
  }

  const { error: updErr } = await supabase.from('guests').update({
    pin_code:              pin,
    pin_set_by_guest:      true,
    is_active:             true,
    activated_at:          new Date().toISOString(),
    activation_token:      null,     // single use
    activation_expires_at: null,
    failed_pin_attempts:   0,
  }).eq('id', guest.id);

  if (updErr) {
    console.error('[guest-auth] account setup failed:', updErr.message);
    return res.status(500).json({ error: 'Could not save your PIN. Please try again.' });
  }

  await supabase.from('audit_logs').insert({
    action:     'guest_account_created',
    table_name: 'guests',
    record_id:  guest.id,
    notes:      `Guest set their own PIN (${booking?.confirmation_id || ''})`,
  });

  // The Yale lock has no API, so Kyle programs the code by hand. Email it
  // to him or he would have to dig it out of the database.
  try {
    const { sendPinNotification } = await import('./_lib/email.js');
    await sendPinNotification({ guest, booking, pin });
  } catch (notifyErr) {
    // Never fail the guest's setup because an internal email didn't send.
    console.error('[guest-auth] PIN notification failed:', notifyErr.message);
  }

  return res.status(200).json({
    success: true,
    first_name: guest.first_name,
    confirmation_id: booking?.confirmation_id || null,
  });
}

// Re-send the account setup link. Reached from the guest portal when a
// guest lands there after paying but hasn't set up an account yet.
//
// Deliberately vague in its responses: it returns the same message whether
// or not the details matched, so this cannot be used to discover whether a
// name and confirmation number are valid.
async function handleResendActivation(req, res) {
  const VAGUE = 'If those details match a confirmed booking, your setup link is on its way.';

  const settings = await getSecuritySettings();
  if (!settings.allow_guest_account_creation) {
    return res.status(403).json({
      error: 'Online account setup is currently unavailable. Please contact us directly.',
    });
  }

  const lastName  = (req.body?.last_name || '').trim();
  const reference = (req.body?.reference || '').trim().toUpperCase();
  if (!lastName || !reference) {
    return res.status(400).json({ error: 'Enter both your last name and confirmation number.' });
  }

  // Rate limit: this sends email, so cap attempts per IP.
  const ip = req.headers['x-forwarded-for']?.split(',')[0] || 'unknown';
  const hourAgo = new Date(Date.now() - 3600000).toISOString();
  const { count } = await supabase
    .from('visitor_logs')
    .select('id', { count: 'exact', head: true })
    .eq('ip_address', ip)
    .eq('page_visited', '/api/guest-auth?resend')
    .gte('created_at', hourAgo);
  if ((count || 0) >= 5) {
    return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
  }
  await supabase.from('visitor_logs').insert({
    ip_address: ip, page_visited: '/api/guest-auth?resend',
    user_agent: req.headers['user-agent']?.slice(0, 250) || null,
  });

  try {
    const { data: booking } = await supabase
      .from('bookings')
      .select('id, confirmation_id, status, deposit_paid_at, payment_status, ' +
              'amount_received, check_in_date, check_out_date, request_id, ' +
              'guests(id, first_name, last_name, email, activated_at)')
      .eq('confirmation_id', reference)
      .single();

    const g = booking?.guests;
    const nameOk = g?.last_name?.trim().toLowerCase() === lastName.toLowerCase();
    const statusOk = ['confirmed', 'paid', 'checked_in'].includes(booking?.status);
    const paidOk = !settings.require_deposit_for_account ||
      !!booking?.deposit_paid_at || booking?.payment_status === 'paid' ||
      Number(booking?.amount_received || 0) > 0;

    if (!booking || !isDeliverableGuestEmail(g?.email) || !nameOk || !statusOk || !paidOk) {
      return res.status(200).json({ message: VAGUE });   // never confirm or deny
    }

    if (g.activated_at) {
      return res.status(200).json({
        message: 'That account is already set up. Sign in with your last name and PIN.',
      });
    }

    const cryptoMod = await import('crypto');
    const token = cryptoMod.randomBytes(24).toString('hex');
    await supabase.from('guests').update({
      activation_token:      token,
      activation_expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
    }).eq('id', g.id);

    const { sendAccountSetup } = await import('./_lib/email.js');
    await sendAccountSetup({
      guest: g,
      booking,
      activation_url: `https://www.generationsgetawayfl.com/activate.html?t=${token}`,
    });

    return res.status(200).json({ message: VAGUE });
  } catch (err) {
    console.error('[guest-auth] resend failed:', err.message);
    return res.status(200).json({ message: VAGUE });
  }
}

// Guests cannot cancel their own booking — a cancellation has refund
// consequences and needs a person to action it. This records the request
// and emails Kyle so nothing depends on the guest finding his address.
async function handleCancellationRequest(req, res) {
  const lastName  = (req.body?.last_name || '').trim();
  const reference = (req.body?.reference || '').trim().toUpperCase();
  const reason    = (req.body?.reason || '').trim().slice(0, 1000);

  if (!lastName || !reference) {
    return res.status(400).json({ error: 'Enter your last name and confirmation number.' });
  }

  // Rate limit — this sends email.
  const ip = req.headers['x-forwarded-for']?.split(',')[0] || 'unknown';
  const hourAgo = new Date(Date.now() - 3600000).toISOString();
  const { count } = await supabase
    .from('visitor_logs')
    .select('id', { count: 'exact', head: true })
    .eq('ip_address', ip)
    .eq('page_visited', '/api/guest-auth?cancel')
    .gte('created_at', hourAgo);
  if ((count || 0) >= 5) {
    return res.status(429).json({ error: 'Too many requests. Please email us directly.' });
  }
  await supabase.from('visitor_logs').insert({
    ip_address: ip, page_visited: '/api/guest-auth?cancel',
    user_agent: req.headers['user-agent']?.slice(0, 250) || null,
  });

  try {
    const { data: booking } = await supabase
      .from('bookings')
      .select('id, request_id, confirmation_id, status, check_in_date, check_out_date, ' +
              'amount_received, guests(id, first_name, last_name, email, phone)')
      .eq('confirmation_id', reference)
      .single();

    const g = booking?.guests;
    const nameOk = g?.last_name?.trim().toLowerCase() === lastName.toLowerCase();

    if (!booking || !nameOk) {
      return res.status(401).json({ error: 'Those details do not match a reservation.' });
    }
    if (['cancelled', 'completed'].includes(booking.status)) {
      return res.status(409).json({ error: 'That reservation is no longer active.' });
    }

    // Work out what the published policy would refund, so Kyle sees it
    // without doing the arithmetic himself.
    const days = Math.ceil(
      (new Date(booking.check_in_date + 'T15:00:00') - new Date()) / 86400000);
    const refund =
      days >= 30 ? { pct: 100, label: 'Full refund',    days } :
      days >= 14 ? { pct: 50,  label: 'Half refund',    days } :
      days >= 7  ? { pct: 25,  label: 'Quarter refund', days } :
                   { pct: 0,   label: 'No refund',      days };

    await supabase.from('audit_logs').insert({
      action:     'cancellation_requested',
      table_name: 'bookings',
      record_id:  booking.id,
      notes:      `Guest requested cancellation (${refund.pct}% per policy)` +
                  (reason ? ` — ${reason.slice(0, 200)}` : ''),
    });

    const { sendCancellationRequest } = await import('./_lib/email.js');
    const sent = await sendCancellationRequest({ guest: g, booking, reason, refund });

    if (!sent?.success) {
      console.error('[guest-auth] Cancellation email failed:', sent?.error);
    }

    return res.status(200).json({
      success: true,
      message: 'Your cancellation request has been sent. We will confirm by email ' +
               'within 24 hours. Your reservation is unchanged until we do.',
      refund_pct: refund.pct,
    });
  } catch (err) {
    console.error('[guest-auth] cancellation request failed:', err.message);
    return res.status(500).json({
      error: 'Could not send your request. Please email kyle@generationsgetawayfl.com directly.',
    });
  }
}
