/**
 * FILE: api/stay-feedback.js
 * ENDPOINT: POST /api/stay-feedback
 * USED BY: Guest Portal Checkout tab (welcome.html)
 * ============================================================
 * Reads or saves the signed-in guest's stay ratings for their
 * current reservation. One row per booking: a second submit
 * updates the existing row.
 *
 * The session token is checked the same way as /api/guest-auth
 * reservation requests. The booking must belong to that guest.
 */

import { supabase } from './_lib/supabase.js';
import { setCors } from './_lib/cors.js';
import { verifyGuestToken } from './_lib/guest-session.js';
import {
  parseStayFeedbackInput,
  stayFeedbackAverage,
  stayFeedbackTableMissing,
  STAY_FEEDBACK_SETUP_MESSAGE,
} from './_lib/stay-feedback.js';

const BOOKING_STATUSES = ['confirmed', 'paid', 'checked_in', 'completed'];

function publicFeedback(row) {
  if (!row) return null;
  return {
    ease_rating: row.ease_rating,
    experience_rating: row.experience_rating,
    comfort_rating: row.comfort_rating,
    comments: row.comments || '',
    average: stayFeedbackAverage(row),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function resolveGuestBooking(guestId, bookingId) {
  if (bookingId) {
    const { data: booking } = await supabase
      .from('bookings')
      .select('id, guest_id, status, check_in_date, check_out_date')
      .eq('id', bookingId)
      .maybeSingle();
    if (!booking) return { error: 'Booking not found.', status: 404 };
    if (String(booking.guest_id) !== String(guestId)) {
      return { error: 'That reservation is not on your account.', status: 403 };
    }
    return { booking };
  }

  const { data: booking } = await supabase
    .from('bookings')
    .select('id, guest_id, status, check_in_date, check_out_date')
    .eq('guest_id', guestId)
    .in('status', BOOKING_STATUSES)
    .order('check_in_date', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!booking) return { error: 'No reservation is on file for stay feedback.', status: 404 };
  return { booking };
}

async function loadExisting(bookingId) {
  const { data, error } = await supabase
    .from('stay_feedback')
    .select('ease_rating, experience_rating, comfort_rating, comments, created_at, updated_at')
    .eq('booking_id', bookingId)
    .maybeSingle();
  return { data, error };
}

export default async function handler(req, res) {
  setCors(req, res);

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  try {
    const body = req.body || {};
    const guestId = verifyGuestToken(body.session_token);
    if (!guestId) {
      return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    }

    const resolved = await resolveGuestBooking(guestId, body.booking_id || null);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const booking = resolved.booking;

    const action = body.action === 'submit' ? 'submit' : 'get';

    if (action === 'get') {
      const { data, error } = await loadExisting(booking.id);
      if (error) {
        if (stayFeedbackTableMissing(error)) {
          return res.status(503).json({ error: STAY_FEEDBACK_SETUP_MESSAGE, setup_required: true });
        }
        throw error;
      }
      return res.status(200).json({
        success: true,
        booking_id: booking.id,
        feedback: publicFeedback(data),
      });
    }

    const parsed = parseStayFeedbackInput(body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const row = {
      guest_id: guestId,
      booking_id: booking.id,
      ease_rating: parsed.ease_rating,
      experience_rating: parsed.experience_rating,
      comfort_rating: parsed.comfort_rating,
      comments: parsed.comments,
    };

    const existing = await loadExisting(booking.id);
    if (existing.error) {
      if (stayFeedbackTableMissing(existing.error)) {
        return res.status(503).json({ error: STAY_FEEDBACK_SETUP_MESSAGE, setup_required: true });
      }
      throw existing.error;
    }

    const { data, error } = await supabase
      .from('stay_feedback')
      .upsert(row, { onConflict: 'booking_id' })
      .select('ease_rating, experience_rating, comfort_rating, comments, created_at, updated_at')
      .single();

    if (error) {
      if (stayFeedbackTableMissing(error)) {
        return res.status(503).json({ error: STAY_FEEDBACK_SETUP_MESSAGE, setup_required: true });
      }
      console.error('[stay-feedback] upsert failed:', error.message);
      return res.status(500).json({ error: 'Could not save your feedback. Please try again.' });
    }

    const wasUpdate = !!existing.data;
    return res.status(200).json({
      success: true,
      updated: wasUpdate,
      booking_id: booking.id,
      feedback: publicFeedback(data),
      message: wasUpdate
        ? 'Thank you. Your stay feedback was updated.'
        : 'Thank you. Your stay feedback was saved.',
    });
  } catch (err) {
    console.error('[stay-feedback]', err.message);
    return res.status(500).json({ error: 'An unexpected error occurred. Please try again.' });
  }
}
