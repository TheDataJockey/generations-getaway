/**
 * FILE: api/chat-feedback.js
 * ENDPOINT: POST /api/chat-feedback
 * USED BY: Guest Portal - Ask Us Tab (welcome.html)
 * ============================================================
 * Records thumbs up or thumbs down on a reply this guest received.
 * The session token is checked, and the log row must belong to them.
 */

import { supabase } from './_lib/supabase.js';
import { setCors } from './_lib/cors.js';
import { verifyGuestToken } from './_lib/guest-session.js';

export default async function handler(req, res) {
  setCors(req, res);

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).end();

  try {
    const { log_id, rating, session_token } = req.body || {};
    const guestId = verifyGuestToken(session_token);
    if (!guestId) return res.status(401).json({ error: 'Please sign in again.' });
    if (!log_id || (rating !== 'up' && rating !== 'down')) {
      return res.status(400).json({ error: 'Missing required fields.' });
    }

    const { error } = await supabase
      .from('chat_logs')
      .update({ guest_rating: rating === 'up' ? 5 : 1 })
      .eq('id', log_id)
      .eq('guest_id', guestId);

    if (error) {
      console.error('[chat-feedback]', error.message);
      return res.status(200).json({ success: false });
    }
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('[chat-feedback]', err.message);
    return res.status(200).json({ success: false });
  }
}
