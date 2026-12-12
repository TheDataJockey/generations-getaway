/**
 * FILE: api/chat.js
 * ENDPOINT: POST /api/chat
 * USED BY: Guest Portal - Ask Us Tab (welcome.html)
 * ============================================================
 * A signed-in guest asks a question. A strong knowledge-base
 * match is returned as Kyle wrote it. Anything else is answered
 * by Claude from the house knowledge only. If the model does
 * not know, or the call fails, the question is saved as
 * unanswered and emailed to the owner. The guest is told the
 * hosts were contacted only when that email is accepted.
 */

import crypto from 'crypto';
import { supabase } from './_lib/supabase.js';
import { setCors } from './_lib/cors.js';
import { verifyGuestToken } from './_lib/guest-session.js';
import { createMessage } from './_lib/anthropic.js';
import { redactGuestPii } from './_lib/redact.js';
import { contextEntries, directMatch } from './_lib/knowledge.js';
import {
  formatAnswerHtml,
  guestFallbackCopy,
  knowledgePrompt,
  parseGuestModelReply,
} from './_lib/chat-reply.js';
import { sendUnansweredQuestion } from './_lib/email.js';

const RATE_LIMIT = 30;
const HOUR_MS = 3600000;

// Questions that could not be written to chat_logs. The hourly count
// reads that table, so a failed insert would otherwise let the guest
// keep going. This map lives only in the current server process: a
// new process, or a different one handling the next request, does not
// see it. When the database count succeeds, that count is the limit.
// A failed count query still refuses the question.
const unloggedQuestions = new Map();

function unloggedSince(guestId) {
  const now = Date.now();
  const stamps = (unloggedQuestions.get(guestId) || []).filter(stamp => now - stamp < HOUR_MS);
  unloggedQuestions.set(guestId, stamps);
  return stamps.length;
}

function noteUnlogged(guestId) {
  const now = Date.now();
  const stamps = (unloggedQuestions.get(guestId) || []).filter(stamp => now - stamp < HOUR_MS);
  stamps.push(now);
  unloggedQuestions.set(guestId, stamps);
}

export default async function handler(req, res) {
  setCors(req, res);

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  try {
    const { question, session_token } = req.body || {};

    if (!question?.trim()) {
      return res.status(400).json({ error: 'Question is required.' });
    }

    const guestId = verifyGuestToken(session_token);
    if (!guestId) {
      return res.status(401).json({ error: 'Please sign in again.' });
    }

    const { data: guest, error: guestError } = await supabase
      .from('guests')
      .select('id, first_name, is_active')
      .eq('id', guestId)
      .maybeSingle();

    if (guestError) throw guestError;
    if (!guest || guest.is_active === false) {
      return res.status(401).json({ error: 'Please sign in again.' });
    }

    const oneHourAgo = new Date(Date.now() - HOUR_MS).toISOString();
    const { count, error: countError } = await supabase
      .from('chat_logs')
      .select('id', { count: 'exact', head: true })
      .eq('guest_id', guest.id)
      .gte('created_at', oneHourAgo);

    if (countError) {
      console.error('[chat] rate limit count failed', countError.message);
      return res.status(429).json({
        notified: false,
        answer: formatAnswerHtml(
          "I can't take another question just now. Please wait a few minutes and try again, or email bookings@generationsgetawayfl.com."
        ),
      });
    }
    if ((count || 0) + unloggedSince(guest.id) >= RATE_LIMIT) {
      return res.status(429).json({
        notified: false,
        answer: formatAnswerHtml(
          "You've sent a lot of messages. Please wait a bit before sending more, or email bookings@generationsgetawayfl.com."
        ),
      });
    }

    const cleanQuestion = question.trim().replace(/<[^>]*>/g, '').substring(0, 500);
    const safeQuestion = redactGuestPii(cleanQuestion);

    const { data: kbRows, error: kbError } = await supabase
      .from('knowledge_base')
      .select('id, question, answer, keywords, times_used, is_active')
      .eq('is_active', true);

    if (kbError) throw kbError;
    const kb = kbRows || [];
    const matched = directMatch(cleanQuestion, kb);

    let answer;
    let answerSource;
    let wasEscalated = false;
    let notified = false;
    let booking = null;

    if (matched) {
      answer = matched.answer;
      answerSource = 'knowledge_base';
      await supabase
        .from('knowledge_base')
        .update({
          times_used: (matched.times_used || 0) + 1,
          last_used_at: new Date().toISOString(),
        })
        .eq('id', matched.id);
    } else {
      const context = contextEntries(cleanQuestion, kb);
      const ai = await createMessage({
        system: knowledgePrompt(context),
        messages: [{ role: 'user', content: safeQuestion }],
        maxTokens: 1500,
        effort: 'low',
      });

      const parsed = ai.ok ? parseGuestModelReply(ai.text) : null;
      const lookupFailed = !ai.ok || !parsed;

      if (!ai.ok) {
        console.error(
          '[chat] model failed',
          ai.status,
          redactGuestPii(ai.error).slice(0, 300)
        );
      } else if (!parsed) {
        console.error('[chat] model reply was not usable JSON');
      }

      if (!lookupFailed && parsed.status === 'answered') {
        answer = parsed.answer;
        answerSource = 'ai';
      } else {
        wasEscalated = true;
        answerSource = 'escalated';
        booking = await currentBooking(guest.id);
        const mailed = await sendUnansweredQuestion({
          firstName: guest.first_name,
          bookingLabel: bookingLabel(booking),
          question: safeQuestion,
          idempotencyKey: escalationKey(guest.id, safeQuestion),
        });
        notified = mailed?.success === true;
        if (!notified) {
          console.error('[chat] escalation email was not sent', mailed?.error || 'not accepted');
        }
        answer = guestFallbackCopy({ notified, lookupFailed });
      }
    }

    const log = await insertChatLog({
      guest_id: guest.id,
      booking_id: booking?.id || null,
      question: safeQuestion,
      answer,
      answer_source: answerSource,
      was_escalated: wasEscalated,
      escalated_at: wasEscalated ? new Date().toISOString() : null,
      host_notified: notified,
      session_id: crypto.createHash('sha256').update(String(session_token)).digest('hex'),
      ip_address: req.headers['x-forwarded-for']?.split(',')[0]?.trim() || null,
      user_agent: req.headers['user-agent'] || null,
    });
    if (!log) noteUnlogged(guest.id);

    return res.status(200).json({
      answer: formatAnswerHtml(answer),
      notified,
      log_id: log?.id || null,
    });
  } catch (err) {
    console.error('[/api/chat]', err.message);
    return res.status(200).json({
      notified: false,
      answer: formatAnswerHtml(guestFallbackCopy({ notified: false, lookupFailed: true })),
    });
  }
}

async function currentBooking(guestId) {
  const { data, error } = await supabase
    .from('bookings')
    .select('id, confirmation_id, request_id, check_in_date, check_out_date, status')
    .eq('guest_id', guestId)
    .in('status', ['confirmed', 'inquiry', 'pending', 'completed'])
    .order('check_in_date', { ascending: false })
    .limit(8);

  if (error || !data?.length) return null;
  const today = new Date().toISOString().slice(0, 10);
  const current = data.find(row => row.check_in_date <= today && row.check_out_date >= today);
  if (current) return current;
  const upcoming = data
    .filter(row => row.check_in_date >= today)
    .sort((a, b) => String(a.check_in_date).localeCompare(String(b.check_in_date)))[0];
  return upcoming || data[0];
}

function bookingLabel(booking) {
  if (!booking) return null;
  if (booking.confirmation_id) return String(booking.confirmation_id);
  if (booking.request_id) return String(booking.request_id);
  if (booking.check_in_date && booking.check_out_date) {
    return `${booking.check_in_date} to ${booking.check_out_date}`;
  }
  return null;
}

function escalationKey(guestId, question) {
  const digest = crypto.createHash('sha256').update(question.toLowerCase()).digest('hex').slice(0, 24);
  return `chat-escalation/${guestId}-${digest}`.slice(0, 256);
}

async function insertChatLog(row) {
  let result = await supabase.from('chat_logs').insert(row).select('id').single();
  if (result.error && /host_notified/i.test(result.error.message || '')) {
    const { host_notified, ...rest } = row;
    result = await supabase.from('chat_logs').insert(rest).select('id').single();
  }
  if (result.error) {
    console.error('[chat] could not record the question', result.error.message);
    return null;
  }
  return result.data;
}
