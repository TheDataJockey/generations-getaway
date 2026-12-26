/**
 * FILE: api/stay-feedback.js
 * ENDPOINT: POST /api/stay-feedback
 * USED BY: Guest Portal - Checkout Tab (welcome.html)
 * ============================================================
 * Reads or saves the signed-in guest's stay feedback for their
 * current reservation. One row per booking: a second submit
 * updates the same row instead of inserting a duplicate.
 *
 * The session token is checked, and the booking must belong to
 * that guest. Ratings and comments never go through the anon key.
 */

import { supabase } from './_lib/supabase.js';
import { setCors } from './_lib/cors.js';
import { verifyGuestToken } from './_lib/guest-session.js';
import {
  STAY_FEEDBACK_SETUP_MESSAGE,
  averageScore,
  parseStayFeedbackInput,
  stayFeedbackTableMissing,
} from './_lib/stay-feedback.js';

const FEEDBACK_SELECT =
  'id, booking_id, guest_id, ease_rating, experience_rating, cleanliness_rating, comments, created_at, updated_at';

async function resolveBooking(guestId, bookingId) {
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

function publicFeedback(row) {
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

    const action = body.action === 'save' ? 'save' : 'get';
    const resolved = await resolveBooking(guestId, body.booking_id || null);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const booking = resolved.booking;

    if (action === 'get') {
      const { data, error } = await supabase
        .from('stay_feedback')
        .select(FEEDBACK_SELECT)
        .eq('booking_id', booking.id)
        .maybeSingle();
      if (stayFeedbackTableMissing(error)) {
        return res.status(503).json({ error: STAY_FEEDBACK_SETUP_MESSAGE, setup_required: true });
      }
      if (error) throw error;
      return res.status(200).json({
        feedback: publicFeedback(data),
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
        .select(FEEDBACK_SELECT)
        .single();
      if (error) throw error;
      saved = data;
    } else {
      const { data, error } = await supabase
        .from('stay_feedback')
        .insert(row)
        .select(FEEDBACK_SELECT)
        .single();
      if (error) {
        // Two tabs submitting at once: unique booking_id, then update.
        if (error.code === '23505') {
          const retry = await supabase
            .from('stay_feedback')
            .update(row)
            .eq('booking_id', booking.id)
            .select(FEEDBACK_SELECT)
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
      feedback: publicFeedback(saved),
      message: existing?.id
        ? 'Your stay feedback was updated. Thank you.'
        : 'Thank you — your stay feedback was saved.',
    });
  } catch (err) {
    console.error('[stay-feedback]', err.message);
    return res.status(500).json({ error: 'Could not save stay feedback. Please try again.' });
  }
}
