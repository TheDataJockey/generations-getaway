/**
 * FILE: api/admin.js
 * ENDPOINT: /api/admin?resource=[name]
 * USED BY: Admin Dashboard (admin/dashboard.html)
 * ============================================================
 * PURPOSE:
 *   The main API file for the Admin Dashboard. Every action
 *   Kyle takes in the dashboard goes through this single file.
 *   All requests require a valid admin session token.
 *
 * ROUTES (the ?resource= parameter selects the action):
 *   dashboard     GET  - Summary stats, recent bookings, alerts
 *   me            GET  - Current admin user info
 *   bookings      GET  - List all bookings with guest details
 *                PATCH - Update status or set PIN codes
 *   guests        GET  - List all guests
 *                POST  - Add guest manually (phone/email booking)
 *                PUT   - Edit existing guest
 *   generate-welcome POST - AI writes a personalized welcome note
 *   knowledge     GET/POST/PUT/DELETE - Manage chatbot Q&A pairs
 *   knowledge-import POST - Turn an uploaded guide into draft entries
 *   chat-logs     GET  - Guest chat history
 *                PATCH - Mark chat as resolved
 *   event-sources GET  - List event API sources
 *                PATCH - Toggle source on/off
 *   requests      GET  - Reservation change/cancel requests
 *                PATCH - Approve or decline a request
 *   stay-feedback GET  - Guest stay ratings and comments
 *   users         GET  - Admin user list (super_admin only)
 *                PATCH - Enable/disable admin user
 *
 * DATABASE TABLES USED:
 *   - admin_users, guests, bookings, knowledge_base,
 *     chat_logs, event_source_settings, reservation_requests,
 *     stay_feedback, audit_logs
 */

import crypto from 'crypto';
import { supabase, missingSupabaseEnv } from './_lib/supabase.js';
import { setCors } from './_lib/cors.js';
import {
  airbnbMoneyColumns,
  airbnbZeroPricing,
  isAirbnbChannelBooking,
  isAirbnbSource,
  isDeliverableGuestEmail,
  isPlaceholderGuestEmail,
  resolveGuestEmail,
} from './_lib/airbnb.js';
import {
  enqueueNameDuplicate,
  findGuestByEmail,
  findGuestsByName,
  mergeGuests,
  resolveAdditionalPerson,
  saveGuest,
} from './_lib/guest-identity.js';
import { createMessage } from './_lib/anthropic.js';
import { redactGuestPii } from './_lib/redact.js';
import {
  allowedCategory,
  guessCategory,
  keywordsFor,
  splitGuide,
} from './_lib/knowledge.js';
import { textFromUpload } from './_lib/guide-file.js';
import {
  STAY_FEEDBACK_SETUP_MESSAGE,
  averageScore,
  stayFeedbackTableMissing,
  summarizeStayFeedback,
} from './_lib/stay-feedback.js';

const ADMIN_CORS_OPTS = {
  methods: 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  headers: 'Content-Type, Authorization',
};

// ── Extract Bearer token ──
function extractToken(req) {
  const auth = req.headers['authorization'] || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : null;
}

// ── Validate admin session token ──
async function validateAdminToken(token, requiredRole = null) {
  if (!token) return { error: 'Unauthorized.', status: 401 };

  const { data: admin } = await supabase
    .from('admin_users')
    .select('id, first_name, last_name, email, role, is_active, session_expires')
    .eq('session_token', token)
    .eq('is_active', true)
    .single();

  if (!admin) return { error: 'Invalid or expired session.', status: 401 };

  if (admin.session_expires && new Date(admin.session_expires) < new Date()) {
    return { error: 'Session expired. Please log in again.', status: 401 };
  }

  const roleLevel = { maintenance: 1, family_admin: 2, super_admin: 3 };
  if (requiredRole && roleLevel[admin.role] < roleLevel[requiredRole]) {
    return { error: 'Insufficient permissions.', status: 403 };
  }

  return { admin };
}

// Money to two decimals. Guards against the float noise that turns
// 1050.0000000000002 into a stored total.
function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

const AIRBNB_MIGRATION_ERROR =
  'Run db/airbnb-and-portal-signins.sql in Supabase before saving an Airbnb booking with no email. Nothing was saved.';

function airbnbSchemaMissing(err) {
  const msg = `${err?.message || ''} ${err?.details || ''} ${err?.hint || ''}`;
  return /payment_status_check/i.test(msg)
    || /null value in column "email"/i.test(msg)
    || err?.code === '23502' && /email/i.test(msg)
    || err?.code === '23514' && /payment_status/i.test(msg);
}

// ── Audit log helper ──
async function logAudit(admin, action, tableName, recordId = null, notes = null) {
  // A silent failure here means admin actions never reach the Activity
  // feed, with nothing to explain why. Log the reason, and retry with a
  // reduced column set in case one of the optional columns is missing.
  const full = {
    admin_id:    admin.id,
    admin_email: admin.email,
    admin_role:  admin.role,
    action,
    table_name:  tableName,
    record_id:   recordId || undefined,
    notes,
  };

  const { error } = await supabase.from('audit_logs').insert(full);
  if (!error) return;

  console.error('[audit] insert failed, retrying minimal:', error.message);
  const { error: err2 } = await supabase.from('audit_logs').insert({
    admin_email: admin.email,
    action,
    table_name:  tableName,
    notes:       notes ? `${notes}${recordId ? ` [${recordId}]` : ''}` : null,
  });
  if (err2) console.error('[audit] minimal insert also failed:', err2.message);
}

// ── Main router ──
export default async function handler(req, res) {
  // Any uncaught throw here would otherwise become Vercel's plain-text
  // "A server error has occurred" page, which the browser can't parse.
  try {
    return await route(req, res);
  } catch (err) {
    console.error('[admin] Unhandled:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        error: 'The admin API could not start.',
        detail: err.message,
      });
    }
  }
}

async function route(req, res) {
  setCors(req, res, ADMIN_CORS_OPTS);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const resource = req.query.resource ||
    req.url.split('resource=')[1]?.split('&')[0];

  const token = extractToken(req);

  // Health check — no auth, reports configuration only. Never returns
  // any secret value, just whether each variable is present.
  if (resource === 'health') {
    const missing = missingSupabaseEnv();
    return res.status(200).json({
      ok: missing.length === 0,
      missing_env: missing,
      configured: {
        supabase_url:      !!process.env.NEXT_PUBLIC_SUPABASE_URL,
        supabase_key:      !!process.env.SUPABASE_SERVICE_ROLE_KEY,
        anthropic_api_key: !!process.env.ANTHROPIC_API_KEY,
        resend_api_key:    !!process.env.RESEND_API_KEY,
        stripe_secret_key: !!process.env.STRIPE_SECRET_KEY,
        stripe_webhook:    !!process.env.STRIPE_WEBHOOK_SECRET,
        cron_secret:       !!process.env.CRON_SECRET,
      },
    });
  }

  switch (resource) {
    case 'dashboard':        return handleDashboard(req, res, token);
    case 'me':               return handleMe(req, res, token);
    case 'guests':           return handleGuests(req, res, token);
    case 'bookings':         return handleBookings(req, res, token);
    case 'generate-welcome': return handleGenerateWelcome(req, res, token);
    case 'knowledge':        return handleKnowledge(req, res, token);
    case 'knowledge-import': return handleKnowledgeImport(req, res, token);
    case 'chat-logs':        return handleChatLogs(req, res, token);
    case 'event-sources':    return handleEventSources(req, res, token);
    case 'requests':         return handleRequests(req, res, auth);
    case 'users':            return handleUsers(req, res, token);
    case 'assistant':        return handleAssistant(req, res, token);
    case 'system-settings':  return handleSystemSettings(req, res, token);
    case 'activity':         return handleActivity(req, res, token);
    case 'pin-reset':        return handlePinReset(req, res, token);
    case 'edit-booking':     return handleEditBooking(req, res, token);
    case 'new-booking':      return handleNewBooking(req, res, token);
    case 'resend-email':     return handleResendEmail(req, res, token);
    case 'send-confirmation': return handleSendConfirmation(req, res, token);
    case 'party':            return handleParty(req, res, token);
    case 'portal-signins':   return handlePortalSignIns(req, res, token);
    case 'stay-feedback':    return handleStayFeedback(req, res, token);
    case 'duplicate-guests': return handleDuplicateGuests(req, res, token);
    case 'pricing-all':
    case 'season':
    case 'settings':
    case 'override':
    case 'code':             return handlePricingAdmin(req, res, token, resource);
    default:
      return res.status(400).json({ error: 'Missing or invalid resource parameter.' });
  }
}

// ════════════════════════════════════
// DASHBOARD
// ════════════════════════════════════
async function handleDashboard(req, res, token) {
  const auth = await validateAdminToken(token);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'GET') return res.status(405).end();

  try {
    const [
      { count: inquiries },
      { count: confirmed },
      { count: guests },
      { count: unanswered },
      { data: recentBookings },
      { data: escalations },
    ] = await Promise.all([
      supabase.from('bookings').select('*', { count: 'exact', head: true }).eq('status', 'inquiry'),
      supabase.from('bookings').select('*', { count: 'exact', head: true }).eq('status', 'confirmed'),
      supabase.from('guests').select('*', { count: 'exact', head: true }).eq('is_active', true),
      supabase.from('chat_logs').select('*', { count: 'exact', head: true })
        .eq('was_escalated', true).is('resolved_at', null),
      // The payment fields are what the dashboard's Payment column needs.
      // Without them that column had nothing to render and sat empty.
      supabase.from('bookings')
        .select('id, status, check_in_date, check_out_date, num_guests, booking_source, ' +
                'payment_status, quoted_total, total_amount, amount_received, ' +
                'extra_charges, stripe_payment_link_url, created_at, ' +
                'guests(first_name, last_name, door_pin)')
        .order('created_at', { ascending: false }).limit(8),
      supabase.from('chat_logs')
        .select('id, question, created_at, guests(first_name, last_name)')
        .eq('was_escalated', true).is('resolved_at', null)
        .order('created_at', { ascending: false }).limit(5),
    ]);

    return res.status(200).json({
      inquiries:  inquiries  || 0,
      confirmed:  confirmed  || 0,
      guests:     guests     || 0,
      unanswered: unanswered || 0,
      recent_bookings: (recentBookings || []).map(b => ({
        id: b.id, status: b.status,
        check_in_date: b.check_in_date, check_out_date: b.check_out_date,
        num_guests: b.num_guests, booking_source: b.booking_source,
        guest_first:          b.guests?.first_name || '—',
        guest_last:           b.guests?.last_name  || '',
        confirmation_number:  b.confirmation_number || '',
        // Same field names the All Bookings table uses, so one shared
        // paymentState() can render both and they cannot disagree.
        payment_status:           b.payment_status,
        quoted_total:             b.quoted_total,
        total_amount:             b.total_amount,
        amount_received:          b.amount_received,
        extra_charges:            b.extra_charges,
        stripe_payment_link_url:  b.stripe_payment_link_url,
        created_at:               b.created_at,
      })),
      escalations: (escalations || []).map(c => ({
        id: c.id, question: c.question, created_at: c.created_at,
        guest_name: c.guests ? `${c.guests.first_name} ${c.guests.last_name}` : 'Guest',
      })),
    });
  } catch (err) {
    console.error('[admin/dashboard]', err.message);
    return res.status(500).json({ error: 'Failed to load dashboard.' });
  }
}

// ════════════════════════════════════
// ME
// ════════════════════════════════════
async function handleMe(req, res, token) {
  const auth = await validateAdminToken(token);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  return res.status(200).json({
    first_name: auth.admin.first_name,
    last_name:  auth.admin.last_name,
    email:      auth.admin.email,
    role:       auth.admin.role,
  });
}

// ════════════════════════════════════
// GUESTS
// ════════════════════════════════════
async function handleGuests(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  try {
    if (req.method === 'GET') {
      const { search = '', filter = '', id } = req.query;

      // Single guest lookup. Without this, ?id= was ignored and the Edit
      // button received the whole list, so every field read as undefined
      // and the form opened blank — indistinguishable from Add Guest.
      if (id) {
        const { data, error } = await supabase
          .from('guests')
          .select('*')
          .eq('id', id)
          .single();
        if (error || !data) return res.status(404).json({ error: 'Guest not found.' });
        return res.status(200).json(data);
      }

      const safeSearch = String(search || '').replace(/[%_,()*]/g, '').slice(0, 80);
      let query = supabase
        .from('guests')
        .select('id, customer_number, first_name, last_name, email, phone, door_pin, total_stays, is_active, is_blacklisted, vip_status, bookings(check_out_date)')
        .is('merged_into_guest_id', null)
        .order('last_name', { ascending: true });
      if (safeSearch) {
        query = query.or(
          `first_name.ilike.%${safeSearch}%,last_name.ilike.%${safeSearch}%,email.ilike.%${safeSearch}%,customer_number.ilike.%${safeSearch}%`
        );
      }
      if (filter === 'vip')         query = query.eq('vip_status', true);
      if (filter === 'blacklisted') query = query.eq('is_blacklisted', true);
      let { data, error } = await query;
      if (error && /customer_number|merged_into/i.test(error.message || '')) {
        let retry = supabase
          .from('guests')
          .select('id, first_name, last_name, email, phone, door_pin, total_stays, is_active, is_blacklisted, vip_status, bookings(check_out_date)')
          .order('last_name', { ascending: true });
        if (safeSearch) {
          retry = retry.or(
            `first_name.ilike.%${safeSearch}%,last_name.ilike.%${safeSearch}%,email.ilike.%${safeSearch}%`
          );
        }
        if (filter === 'vip') retry = retry.eq('vip_status', true);
        if (filter === 'blacklisted') retry = retry.eq('is_blacklisted', true);
        const second = await retry;
        data = second.data;
        error = second.error;
      }
      if (error) throw error;
      return res.status(200).json({
        guests: (data || []).map(g => ({
          ...g,
          last_stay: g.bookings?.sort((a,b) => new Date(b.check_out_date) - new Date(a.check_out_date))[0]?.check_out_date || null,
          bookings: undefined,
        }))
      });
    }

    if (req.method === 'POST') {
      const body   = sanitizeGuest(req.body);
      const errors = validateGuest(body);
      if (errors.length) return res.status(400).json({ error: errors.join(' ') });

      const channel = isAirbnbSource(body.booking_source);
      const resolved = resolveGuestEmail(body.email, { airbnbChannel: channel });
      if (resolved.error) return res.status(400).json({ error: resolved.error });

      // A real email reuses that customer. The same name with a
      // different or blank email creates a new customer and files
      // the pair for review. The placeholder inbox is not an email.
      const saved = await saveGuest(supabase, {
        first_name: body.first_name,
        last_name: body.last_name,
        email: resolved.email,
        phone: body.phone,
        extra: {
          emergency_name: body.emergency_name,
          emergency_phone: body.emergency_phone,
          // pin_code is the portal login. door_pin is the Yale keypad.
          pin_code: body.pin_code,
          door_pin: body.pin_code,
          pin_created_at: new Date().toISOString(),
          pin_expires_at: body.check_out_date ? new Date(body.check_out_date + 'T23:59:59').toISOString() : null,
          guest_notes: body.guest_notes,
          maintenance_notes: body.maintenance_notes,
          payment_notes: body.payment_notes,
          access_notes: body.access_notes,
          review_notes: body.review_notes,
          general_notes: body.general_notes,
        },
      });
      if (saved.error) {
        if (airbnbSchemaMissing(saved.error)) {
          return res.status(400).json({ error: AIRBNB_MIGRATION_ERROR });
        }
        throw saved.error;
      }
      const guest = saved.guest;
      if (saved.reused && body.pin_code && body.pin_code !== guest.door_pin) {
        await supabase.from('guests').update({ door_pin: body.pin_code }).eq('id', guest.id);
      }

      const nights = body.check_in_date && body.check_out_date
        ? Math.round((new Date(body.check_out_date) - new Date(body.check_in_date)) / 86400000) : null;

      /* ── Price the stay ───────────────────────────────────────
         A booking added here used to be stored with no quoted_total
         at all, so the dashboard showed no price and every payment
         button computed an amount owed of zero.

         Two ways to get a figure, in order:
           1. A nightly rate typed into the form — a negotiated or
              after-the-fact rate, which should beat the calendar.
           2. The pricing engine, the same one that quotes a guest
              on the booking form.

         The engine refuses past check-in dates, which is exactly
         when a booking gets entered by hand, so a failure there is
         expected rather than exceptional — fall back to the typed
         rate, and if there isn't one, leave it unpriced and say so
         rather than inventing a number. */
      let pricing   = {};
      let priceNote = null;

      if (nights && nights > 0) {
        const manualRate = Number(body.nightly_rate);
        let taxRate    = 0.13;   // only used if the config can't be read
        let components = null;

        try {
          const { loadConfig, computeQuote } = await import('./pricing.js');
          const cfg  = await loadConfig();
          taxRate    = Number(cfg.taxRate) || taxRate;
          components = cfg.taxComponents || null;

          if (!(manualRate > 0)) {
            const q = computeQuote(cfg, {
              check_in:  body.check_in_date,
              check_out: body.check_out_date,
            });
            if (!q.error) {
              const sched = q.payment_schedule || null;
              pricing = {
                quoted_subtotal:  q.subtotal,
                quoted_discount:  q.discount,
                quoted_tax:       q.tax,
                quoted_total:     q.total,
                total_amount:     q.total,
                tax_breakdown:    q.tax_components || null,
                deposit_amount:   sched ? sched.deposit_amount : null,
                balance_amount:   sched ? sched.balance_amount : null,
                balance_due_date: sched && sched.split ? sched.balance_due_date : null,
              };
            } else {
              priceNote = q.error;
            }
          }
        } catch (pErr) {
          console.warn('[admin/guests] pricing engine unavailable:', pErr.message);
          priceNote = 'Could not reach the pricing engine.';
        }

        // Typed rate wins, and also covers the engine declining.
        if (!pricing.quoted_total && manualRate > 0) {
          const subtotal = round2(manualRate * nights);

          // Split the tax the way the engine would, so this booking
          // lands on both returns rather than only in the combined
          // figure. 7% is owed to the state, 6% direct to Broward.
          const split = (components || []).map(c => ({
            key: c.key, label: c.label, rate: c.rate,
            remit_to: c.remit_to, amount: round2(subtotal * c.rate),
          }));

          // The total is the SUM OF THE SPLIT, never subtotal x a
          // separate rate. Deriving it twice is how a stored
          // quoted_tax ends up disagreeing with the components it
          // is supposed to be made of.
          const tax   = split.length
            ? round2(split.reduce((sum, c) => sum + c.amount, 0))
            : round2(subtotal * taxRate);
          const total = round2(subtotal + tax);

          pricing = {
            quoted_subtotal:  subtotal,
            quoted_discount:  0,
            quoted_tax:       tax,
            quoted_total:     total,
            total_amount:     total,
            tax_breakdown:    split.length ? split : null,
            deposit_amount:   null,
            balance_amount:   null,
            balance_due_date: null,
          };
          priceNote = null;
        }
      }

      if (!channel && !pricing.quoted_total) {
        priceNote = priceNote ||
          'No nightly rate was entered and the stay could not be priced automatically.';
      }
      if (channel) {
        pricing = airbnbMoneyColumns();
        priceNote = 'Airbnb collects payment. This stay is recorded at $0.';
      }

      const { data: booking, error: bErr } = await supabase
        .from('bookings')
        .insert({
          guest_id: guest.id, check_in_date: body.check_in_date,
          check_out_date: body.check_out_date, num_guests: body.num_guests,
          booking_source: body.booking_source,
          nightly_rate: channel ? 0 : body.nightly_rate,
          num_nights: nights, yale_pin_code: body.pin_code,
          welcome_note: body.welcome_note, status: 'confirmed',
          ...pricing,
        })
        .select('id').single();
      if (bErr) {
        if (airbnbSchemaMissing(bErr)) {
          return res.status(400).json({ error: AIRBNB_MIGRATION_ERROR });
        }
        throw bErr;
      }

      await logAudit(auth.admin, 'created', 'guests', guest.id, `Created: ${body.first_name} ${body.last_name}`);
      return res.status(200).json({
        guest_id:     guest.id,
        booking_id:   booking.id,
        // Lets the form say so immediately, rather than the missing
        // price only surfacing later in the bookings list.
        quoted_total: pricing.quoted_total ?? null,
        price_note:   priceNote,
      });
    }

    if (req.method === 'PUT') {
      const body = sanitizeGuest(req.body);
      if (!body.id) return res.status(400).json({ error: 'Guest ID required.' });
      if (body.email) {
        const owner = await findGuestByEmail(supabase, body.email);
        if (owner && String(owner.id) !== String(body.id)) {
          return res.status(409).json({
            error: `That email already belongs to ${owner.customer_number || 'another guest'}.`,
          });
        }
      }
      // A real address replaces theirs. The shared Airbnb inbox (any
      // airbnb* address at generationsgetawayfl.com or the misspelled
      // generationsgetwawayfl.com) is cleared to null, even if the
      // browser sent it. A blank field leaves the stored email alone.
      const emailPatch = isPlaceholderGuestEmail(body.email)
        ? { email: null }
        : isDeliverableGuestEmail(body.email)
        ? { email: body.email }
        : {};
      await supabase.from('guests').update({
        first_name: body.first_name, last_name: body.last_name, phone: body.phone,
        ...emailPatch,
        emergency_name: body.emergency_name, emergency_phone: body.emergency_phone,
        guest_notes: body.guest_notes, maintenance_notes: body.maintenance_notes,
        payment_notes: body.payment_notes, access_notes: body.access_notes,
        review_notes: body.review_notes, general_notes: body.general_notes,
      }).eq('id', body.id);
      const sameName = await findGuestsByName(supabase, body.first_name, body.last_name, body.id);
      for (const other of sameName) {
        await enqueueNameDuplicate(supabase, body.id, other.id);
      }
      await logAudit(auth.admin, 'updated', 'guests', body.id);
      return res.status(200).json({ success: true });
    }

    return res.status(405).end();
  } catch (err) {
    console.error('[admin/guests]', err.message);
    return res.status(500).json({ error: 'An unexpected error occurred.' });
  }
}

// ════════════════════════════════════
// BOOKINGS
// ════════════════════════════════════
async function handleBookings(req, res, token) {
  const auth = await validateAdminToken(token, 'maintenance');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  try {
    if (req.method === 'GET') {
      const { status = '', search = '', year, month, id } = req.query;

      // Single booking lookup
      if (id) {
        const { data, error } = await supabase
          .from('bookings')
          .select('*, guests(customer_number, first_name, last_name, email, phone, door_pin)')
          .eq('id', id)
          .single();
        if (error) throw error;

        // Return the same flattened shape the list view uses, at the top
        // level, so the dashboard modal can read it directly. `booking`
        // is kept for any caller that still expects the nested form.
        const flat = {
          ...data,
          guest_first: data.guests?.first_name || '—',
          guest_last:  data.guests?.last_name  || '',
          // The door code lives on the guest now; the booking column is
          // only a fallback until the migration has settled everywhere.
          door_pin:    data.guests?.door_pin || data.yale_pin_code || null,
          guest_email: data.guests?.email      || '',
          guest_phone: data.guests?.phone      || '',
          customer_number: data.guests?.customer_number || '',
        };
        delete flat.guests;
        const hist = await confirmationHistory(id);
        flat.confirmation_email_sent_at = hist.last_sent_at;
        return res.status(200).json({ ...flat, booking: data });
      }
      let query = supabase
        .from('bookings')
        .select('id, status, check_in_date, check_out_date, num_nights, num_guests, booking_source, total_amount, quoted_total, amount_received, balance_due, extra_charges, payment_method, payment_status, stripe_payment_link_url, request_id, confirmation_id, created_at, guests(customer_number, first_name, last_name, email, phone, door_pin)')
        .order('check_in_date', { ascending: false });
      if (status) query = query.eq('status', status);
      if (year && month) {
        const y = parseInt(year), m = parseInt(month);
        const monthStart = `${y}-${String(m).padStart(2,'0')}-01`;
        // Date.UTC avoids the last day slipping backwards on a server
        // running behind UTC.
        const monthEnd   = new Date(Date.UTC(y, m, 0)).toISOString().split('T')[0];
        // Fetch bookings that overlap with this month at all
        query = query
          .lte('check_in_date',  monthEnd)    // starts on or before last day
          .gte('check_out_date', monthStart); // ends on or after first day
      }
      let { data, error } = await query;

      // If a column in the wide select doesn't exist yet (a migration not
      // run), Postgres rejects the WHOLE query and the calendar shows
      // nothing. Retry with only the columns the calendar actually needs.
      if (error) {
        console.error('[admin/bookings] Wide select failed, retrying minimal:', error.message);
        let retry = supabase
          .from('bookings')
          .select('id, status, check_in_date, check_out_date, num_nights, num_guests, guests(first_name, last_name, email, phone)')
          .order('check_in_date', { ascending: false });
        if (status) retry = retry.eq('status', status);
        if (year && month) {
          const y = parseInt(year), m = parseInt(month);
          const monthStart = `${y}-${String(m).padStart(2, '0')}-01`;
          const monthEnd   = new Date(Date.UTC(y, m, 0)).toISOString().split('T')[0];
          retry = retry.lte('check_in_date', monthEnd).gte('check_out_date', monthStart);
        }
        const second = await retry;
        if (second.error) throw second.error;
        data = second.data;
      }

      // NOTE: the bookings table in the dashboard renders payment state and
      // decides which action buttons to show. Those fields must be returned
      // here or the buttons key off undefined and never appear.
      let bookings = (data || []).map(b => ({
        id: b.id, status: b.status,
        check_in_date: b.check_in_date, check_out_date: b.check_out_date,
        num_nights: b.num_nights, num_guests: b.num_guests,
        booking_source: b.booking_source,
        total_amount:  b.total_amount ?? b.quoted_total ?? null,
        quoted_total:  b.quoted_total ?? null,
        amount_received: b.amount_received ?? null,
        balance_due:   b.balance_due ?? null,
        extra_charges: b.extra_charges ?? 0,
        payment_status: b.payment_status ?? null,
        stripe_payment_link_url: b.stripe_payment_link_url ?? null,
        request_id:    b.request_id ?? null,
        created_at:    b.created_at ?? null,
        guest_first: b.guests?.first_name || '—', guest_last: b.guests?.last_name || '',
        customer_number: b.guests?.customer_number || '',
        guest_email: b.guests?.email || '', guest_phone: b.guests?.phone || '',
        door_pin:    b.guests?.door_pin || null,
      }));
      if (search) {
        const q = search.toLowerCase();
        bookings = bookings.filter(b =>
          b.guest_first.toLowerCase().includes(q) || b.guest_last.toLowerCase().includes(q)
        );
      }
      return res.status(200).json({ bookings });
    }

    if (req.method === 'PATCH') {
      if (auth.admin.role === 'maintenance') return res.status(403).json({ error: 'Insufficient permissions.' });
      const { id, status, pin_code, yale_pin_code } = req.body;
      if (!id) return res.status(400).json({ error: 'Booking ID required.' });

      // Build update payload — handle status change OR code update
      const updates = {};

      if (status) {
        const valid = ['inquiry','pending','confirmed','cancelled','completed','paid','refunded'];
        if (!valid.includes(status)) return res.status(400).json({ error: 'Invalid status.' });
        updates.status = status;
        if (status === 'cancelled') updates.cancelled_at = new Date().toISOString();

        if (status === 'confirmed') {
          const { data: bk } = await supabase
            .from('bookings')
            .select('guest_id, check_in_date, check_out_date, status, confirmation_id')
            .eq('id', id).single();

          // Guard against re-approving. The dashboard hides the button once
          // a booking is confirmed, but a stale tab could still post this,
          // which would reissue the confirmation email to the guest.
          if (bk?.status === 'confirmed' || bk?.status === 'paid') {
            return res.status(409).json({
              error: `This booking is already confirmed${
                bk.confirmation_id ? ` (${bk.confirmation_id})` : ''}.`,
              already_confirmed: true,
            });
          }

          // Refuse to confirm a stay that overlaps one already confirmed.
          // The guest calendar hides taken dates, but nothing previously
          // stopped an admin approving two requests for the same week.
          if (bk?.check_in_date && bk?.check_out_date) {
            const { data: clashes } = await supabase
              .from('bookings')
              .select('id, request_id, check_in_date, check_out_date, guests(first_name, last_name)')
              .in('status', ['confirmed', 'paid', 'checked_in'])
              .neq('id', id)
              .lt('check_in_date', bk.check_out_date)
              .gt('check_out_date', bk.check_in_date);

            if (clashes && clashes.length) {
              const c = clashes[0];
              const who = c.guests
                ? `${c.guests.first_name || ''} ${c.guests.last_name || ''}`.trim()
                : 'another guest';
              return res.status(409).json({
                error: `These dates clash with a confirmed booking ` +
                       `(${c.check_in_date} to ${c.check_out_date}` +
                       `${who ? ' — ' + who : ''}` +
                       `${c.request_id ? ', ' + c.request_id : ''}). ` +
                       `Decline this request or change the dates first.`,
                conflict: {
                  id: c.id,
                  request_id: c.request_id,
                  check_in_date: c.check_in_date,
                  check_out_date: c.check_out_date,
                },
              });
            }
          }

          // Issue a confirmation number on first confirmation. Requests
          // that are declined never consume one, so the RES sequence
          // reflects real bookings rather than enquiry volume.
          try {
            const { data: existing } = await supabase
              .from('bookings').select('confirmation_id').eq('id', id).single();
            if (!existing?.confirmation_id) {
              const { data: confId, error: idErr } =
                await supabase.rpc('next_public_id', { p_prefix: 'RES' });
              if (idErr) console.error('[bookings] confirmation id failed:', idErr.message);
              else updates.confirmation_id = confId;
            }
            updates.confirmed_at = new Date().toISOString();
          } catch (cErr) {
            console.error('[bookings] confirmation id threw:', cErr.message);
          }

          // Activate guest record when booking is confirmed
          if (bk?.guest_id) {
            await supabase.from('guests')
              .update({ is_active: true })
              .eq('id', bk.guest_id);
          }
        }
      }

      if (pin_code !== undefined)      updates.pin_code      = pin_code;
      if (yale_pin_code !== undefined) updates.yale_pin_code = yale_pin_code;

      /*
         The door code belongs to the GUEST, so one person carries one code
         across every stay they take. The booking column is still written
         above as a fallback while the migration settles, but the guest's
         door_pin is what everything reads first.

         This looks the booking up again rather than reusing `bk`: that one
         is declared inside the status-change branch above, so it does not
         exist on a request that only changes the PIN — which is every
         request this block actually cares about.
      */
      if (yale_pin_code !== undefined) {
        const { data: pinBooking } = await supabase
          .from('bookings').select('guest_id').eq('id', id).single();
        if (pinBooking?.guest_id) {
          const { error: dpErr } = await supabase.from('guests')
            .update({ door_pin: yale_pin_code })
            .eq('id', pinBooking.guest_id);
          if (dpErr) console.error('[bookings] door_pin update failed:', dpErr.message);
        }
      }

      if (Object.keys(updates).length === 0)
        return res.status(400).json({ error: 'Nothing to update.' });

      const { error } = await supabase.from('bookings').update(updates).eq('id', id);
      if (error) {
        // 23P01 = exclusion_violation, raised by the overlap constraint.
        if (error.code === '23P01') {
          return res.status(409).json({
            error: 'These dates clash with a booking that is already confirmed. ' +
                   'Refresh the bookings list to see the conflict.',
          });
        }
        throw error;
      }
      await logAudit(auth.admin, 'updated', 'bookings', id, `Status → ${status}`);

      // Tell the guest. Email failure must never undo a status change,
      // so it is reported back rather than thrown.
      let emailed = null;
      if (status === 'confirmed' || status === 'cancelled') {
        try {
          const { data: full } = await supabase
            .from('bookings')
            .select('*, guests(customer_number, first_name, last_name, email, phone, door_pin)')
            .eq('id', id)
            .single();

          const g = full?.guests;
          if (isDeliverableGuestEmail(g?.email)) {
            const mail = await import('./_lib/email.js');
            const payload = { guest: g, booking: full };

            // Approval reaches everyone on the booking. A decline does
            // not — it is the booker's business, and the others may not
            // even know a request was made.
            if (status === 'confirmed') {
              const fan    = await mail.sendToParty(mail.sendBookingApproved, payload);
              const result = fan?.primary;
              const extras = (fan?.additional || []).filter(r => r.success).length;
              emailed = result?.success
                ? `Emailed ${g.email}` + (extras ? ` and ${extras} additional guest(s)` : '')
                : `Email failed: ${result?.error || 'unknown'}`;
            } else {
              const result = await mail.sendBookingDeclined(payload);
              emailed = result?.success
                ? `Emailed ${g.email}`
                : `Email failed: ${result?.error || 'unknown'}`;
            }
          } else {
            emailed = 'No guest email on file — nothing sent.';
          }
        } catch (mailErr) {
          console.error('[admin/bookings] Email failed:', mailErr.message);
          emailed = `Email failed: ${mailErr.message}`;
        }
      }

      return res.status(200).json({ success: true, status, emailed });
    }

    return res.status(405).end();
  } catch (err) {
    console.error('[admin/bookings]', err);
    return res.status(500).json({
      error: 'Could not update the booking.',
      detail: err.message,
    });
  }
}

// ════════════════════════════════════
// GENERATE WELCOME NOTE (AI)
// ════════════════════════════════════
async function handleGenerateWelcome(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'POST') return res.status(405).end();

  try {
    const { first_name, last_name, check_in, check_out, num_guests } = req.body;
    if (!first_name || !check_in || !check_out) {
      return res.status(400).json({ error: 'Guest name and dates are required.' });
    }

    const fmt = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
    });
    const nights = Math.round((new Date(check_out) - new Date(check_in)) / 86400000);

    const result = await createMessage({
      maxTokens: 800,
      effort: 'low',
      system: `You are writing a warm, personalized welcome note for a guest at Generations Getaway LLC, a luxury short-term rental in Fort Lauderdale, FL at 647 NE 16th Terrace with a heated pool, spa, and outdoor living space. Write 2-4 sentences: address the guest by first name, mention arrival warmly, reference 1-2 property features, end with a warm sentiment. Sound personal, not corporate. Do NOT mention checkout or house rules. Return ONLY the note text.`,
      messages: [{
        role: 'user',
        content: redactGuestPii(
          `Guest first name: ${first_name}\nArrival: ${fmt(check_in)}\nDeparture: ${fmt(check_out)}\nNights: ${nights}\nParty size: ${num_guests || 1}`
        ),
      }],
    });

    if (!result.ok) {
      console.error('[admin/generate-welcome] model', result.status, redactGuestPii(result.error).slice(0, 300));
      throw new Error('AI generation failed.');
    }
    const note = result.text.trim();
    if (!note) throw new Error('Empty AI response.');
    return res.status(200).json({ welcome_note: note });

  } catch (err) {
    console.error('[admin/generate-welcome]', err.message);
    return res.status(500).json({ error: 'Could not generate welcome note. Please write one manually.' });
  }
}

// ════════════════════════════════════
// KNOWLEDGE BASE
// ════════════════════════════════════
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanKnowledgeEntry(body) {
  const question = String(body?.question || '').trim().slice(0, 200);
  const answer = String(body?.answer || '').trim().slice(0, 4000);
  if (!question || !answer) return { error: 'A question and an answer are required.' };
  return {
    category: allowedCategory(body?.category),
    question,
    answer,
    keywords: keywordsFor(question, answer, body?.keywords),
  };
}

async function markQuestionAnswered(chatLogId, adminId) {
  if (!UUID_RE.test(String(chatLogId || ''))) return;
  await supabase.from('chat_logs').update({
    resolved_at: new Date().toISOString(),
    resolved_by: adminId,
    added_to_kb: true,
  }).eq('id', chatLogId);
}

async function listUnanswered() {
  const columnsWithFlag = 'id, question, created_at, host_notified, guests(first_name)';
  const columns = 'id, question, created_at, guests(first_name)';
  const run = (cols) => supabase
    .from('chat_logs')
    .select(cols)
    .eq('was_escalated', true)
    .is('resolved_at', null)
    .order('created_at', { ascending: false })
    .limit(20);

  let result = await run(columnsWithFlag);
  if (result.error && /host_notified/i.test(result.error.message || '')) {
    result = await run(columns);
  }
  if (result.error) throw result.error;
  return (result.data || []).map(row => ({
    id: row.id,
    question: row.question,
    created_at: row.created_at,
    first_name: row.guests?.first_name || 'Guest',
    host_notified: row.host_notified,
    suggested_category: guessCategory(row.question),
  }));
}

async function handleKnowledge(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  try {
    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('knowledge_base')
        .select('id, category, question, answer, keywords, times_used, is_active, updated_at')
        .eq('is_active', true)
        .order('category');
      if (error) throw error;
      const unanswered = await listUnanswered();
      return res.status(200).json({ entries: data || [], unanswered });
    }

    if (req.method === 'POST') {
      const incoming = Array.isArray(req.body?.entries) ? req.body.entries : [req.body || {}];
      if (!incoming.length || incoming.length > 60) {
        return res.status(400).json({ error: 'Send one entry, or up to 60 reviewed entries.' });
      }
      const rows = [];
      for (const item of incoming) {
        const cleaned = cleanKnowledgeEntry(item);
        if (cleaned.error) {
          if (incoming.length === 1) return res.status(400).json({ error: cleaned.error });
          continue;
        }
        rows.push({ ...cleaned, created_by: auth.admin.id, chat_log_id: item.chat_log_id });
      }
      if (!rows.length) return res.status(400).json({ error: 'A question and an answer are required.' });

      const { data, error } = await supabase
        .from('knowledge_base')
        .insert(rows.map(({ chat_log_id, ...row }) => row))
        .select('id');
      if (error) throw error;

      for (const row of rows) {
        if (row.chat_log_id) await markQuestionAnswered(row.chat_log_id, auth.admin.id);
      }
      await logAudit(auth.admin, 'created', 'knowledge_base', data?.[0]?.id || null, `${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}`);
      return res.status(200).json({ id: data?.[0]?.id || null, saved: data?.length || rows.length });
    }

    if (req.method === 'PUT') {
      const cleaned = cleanKnowledgeEntry(req.body);
      if (!UUID_RE.test(String(req.body?.id || ''))) return res.status(400).json({ error: 'ID required.' });
      if (cleaned.error) return res.status(400).json({ error: cleaned.error });
      const { error } = await supabase.from('knowledge_base')
        .update({ ...cleaned, updated_by: auth.admin.id })
        .eq('id', req.body.id);
      if (error) throw error;
      await logAudit(auth.admin, 'updated', 'knowledge_base', req.body.id);
      return res.status(200).json({ success: true });
    }

    if (req.method === 'DELETE') {
      const id = req.query.id || req.body?.id;
      if (!UUID_RE.test(String(id || ''))) return res.status(400).json({ error: 'ID required.' });
      await supabase.from('knowledge_base').update({ is_active: false }).eq('id', id);
      await logAudit(auth.admin, 'deleted', 'knowledge_base', id);
      return res.status(200).json({ success: true });
    }
    return res.status(405).end();
  } catch (err) {
    console.error('[admin/knowledge]', err.message);
    return res.status(500).json({ error: 'An unexpected error occurred.' });
  }
}

async function handleKnowledgeImport(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'POST') return res.status(405).end();

  try {
    const text = await textFromUpload(req.body || {});
    const entries = splitGuide(text);
    if (!entries.length) {
      return res.status(400).json({
        error: 'No sections were found. Use headings, blank lines between topics, or paste a shorter section.',
      });
    }
    return res.status(200).json({ entries });
  } catch (err) {
    console.error('[admin/knowledge-import]', err.message);
    const status = err.status || 400;
    return res.status(status).json({ error: err.message || 'Could not read that file.' });
  }
}

// ════════════════════════════════════
// CHAT LOGS
// ════════════════════════════════════
async function handleChatLogs(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  try {
    if (req.method === 'GET') {
      const { filter = '' } = req.query;
      let query = supabase
        .from('chat_logs')
        .select('id, question, answer, answer_source, was_escalated, resolved_at, created_at, guest_rating, guests(first_name, last_name)')
        .order('created_at', { ascending: false }).limit(50);
      if (filter === 'escalated') query = query.eq('was_escalated', true).is('resolved_at', null);
      if (filter === 'resolved')  query = query.not('resolved_at', 'is', null);
      const { data, error } = await query;
      if (error) throw error;
      return res.status(200).json({
        logs: (data || []).map(c => ({
          ...c,
          guest_name: c.guests ? `${c.guests.first_name} ${c.guests.last_name}` : 'Guest',
          guests: undefined,
        }))
      });
    }
    if (req.method === 'PATCH') {
      const { id, resolved } = req.body;
      if (!id) return res.status(400).json({ error: 'ID required.' });
      await supabase.from('chat_logs').update({
        resolved_at: resolved ? new Date().toISOString() : null,
        resolved_by: resolved ? auth.admin.id : null,
      }).eq('id', id);
      return res.status(200).json({ success: true });
    }
    return res.status(405).end();
  } catch (err) {
    console.error('[admin/chat-logs]', err.message);
    return res.status(500).json({ error: 'An unexpected error occurred.' });
  }
}

// ════════════════════════════════════
// EVENT SOURCES
// ════════════════════════════════════
async function handleEventSources(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  try {
    if (req.method === 'GET') {
      const { data, error } = await supabase.from('event_source_settings').select('*').order('source_name');
      if (error) throw error;
      return res.status(200).json({ sources: data });
    }
    if (req.method === 'PATCH') {
      const { source_name, is_active } = req.body;
      if (!source_name) return res.status(400).json({ error: 'Source name required.' });
      if (source_name === 'manual') return res.status(400).json({ error: 'Manual source cannot be toggled.' });
      await supabase.from('event_source_settings').update({ is_active, updated_by: auth.admin.id }).eq('source_name', source_name);
      await supabase.from('events').update({ source_active: is_active }).eq('source', source_name);
      await logAudit(auth.admin, 'updated', 'event_source_settings', null, `Toggled ${source_name} to ${is_active ? 'ON' : 'OFF'}`);
      return res.status(200).json({ success: true });
    }
    return res.status(405).end();
  } catch (err) {
    console.error('[admin/event-sources]', err.message);
    return res.status(500).json({ error: 'An unexpected error occurred.' });
  }
}

// ════════════════════════════════════
// ADMIN USERS
// ════════════════════════════════════
// ════════════════════════════════════════════════════════════════
// RESOURCE: Reservation Requests
// ════════════════════════════════════════════════════════════════
async function handleRequests(req, res, auth) {
  // GET — list requests
  if (req.method === 'GET') {
    const { status } = req.query;

    let query = supabase
      .from('reservation_requests')
      .select(`
        id, request_number, request_type, status,
        requested_details, guest_notes, admin_notes,
        created_at, updated_at, resolved_at,
        bookings(confirmation_number, check_in_date, check_out_date),
        guests(first_name, last_name, email)
      `)
      .order('created_at', { ascending: false })
      .limit(100);

    if (status) query = query.eq('status', status);

    const { data, error } = await query;
    if (error) throw error;

    return res.status(200).json({
      requests: (data || []).map(r => ({
        id:                   r.id,
        request_number:       r.request_number,
        request_type:         r.request_type,
        status:               r.status,
        requested_details:    r.requested_details,
        guest_notes:          r.guest_notes,
        admin_notes:          r.admin_notes,
        created_at:           r.created_at,
        resolved_at:          r.resolved_at,
        guest_first:          r.guests?.first_name || '—',
        guest_last:           r.guests?.last_name  || '',
        guest_email:          r.guests?.email      || '',
        confirmation_number:  r.bookings?.confirmation_number || '',
        check_in_date:        r.bookings?.check_in_date || '',
        check_out_date:       r.bookings?.check_out_date || '',
      })),
    });
  }

  // PATCH — resolve a request (approve or decline)
  if (req.method === 'PATCH') {
    const { id, status, admin_notes } = req.body;
    if (!id || !['approved','declined','cancelled'].includes(status)) {
      return res.status(400).json({ error: 'Valid request ID and status required.' });
    }

    const { error } = await supabase
      .from('reservation_requests')
      .update({
        status,
        admin_notes: admin_notes || null,
        resolved_at: new Date().toISOString(),
        resolved_by: auth.admin.id,
      })
      .eq('id', id);

    if (error) throw error;

    await logAudit(auth.admin, status === 'approved' ? 'updated' : 'updated',
      'reservation_requests', id, null, { status, admin_notes });

    return res.status(200).json({ success: true });
  }

  return res.status(405).json({ error: 'Method not allowed.' });
}


async function handleUsers(req, res, token) {
  const auth = await validateAdminToken(token, 'super_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  try {
    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('admin_users')
        .select('id, first_name, last_name, email, role, is_active, totp_verified, last_login_at')
        .order('last_name');
      if (error) throw error;
      return res.status(200).json({ users: data });
    }
    if (req.method === 'PATCH') {
      const { id, is_active } = req.body;
      if (!id) return res.status(400).json({ error: 'User ID required.' });
      if (id === auth.admin.id && !is_active) return res.status(400).json({ error: 'You cannot deactivate your own account.' });
      await supabase.from('admin_users').update({
        is_active,
        deactivated_at: !is_active ? new Date().toISOString() : null,
      }).eq('id', id);
      await logAudit(auth.admin, 'updated', 'admin_users', id, `User ${is_active ? 'activated' : 'deactivated'}`);
      return res.status(200).json({ success: true });
    }
    return res.status(405).end();
  } catch (err) {
    console.error('[admin/users]', err.message);
    return res.status(500).json({ error: 'An unexpected error occurred.' });
  }
}

// ════════════════════════════════════
// GUEST PAYLOAD HELPERS
// ════════════════════════════════════

/** Sanitize all guest input fields. */
function sanitizeGuest(body) {
  const s = (v) => v?.toString().trim().replace(/<[^>]*>/g, '') || null;
  return {
    id: s(body.id), first_name: s(body.first_name), last_name: s(body.last_name),
    email: s(body.email)?.toLowerCase(), phone: s(body.phone),
    emergency_name: s(body.emergency_name), emergency_phone: s(body.emergency_phone),
    check_in_date: s(body.check_in_date), check_out_date: s(body.check_out_date),
    num_guests: parseInt(body.num_guests) || 1, booking_source: s(body.booking_source),
    pin_code: s(body.pin_code), nightly_rate: parseFloat(body.nightly_rate) || null,
    // Payment fields
    payment_method:   s(body.payment_method),
    payment_status:   s(body.payment_status) || 'pending',
    total_amount:     parseFloat(body.total_amount)    || null,
    amount_received:  parseFloat(body.amount_received) || null,
    balance_due:      parseFloat(body.balance_due)     || null,
    security_deposit: parseFloat(body.security_deposit) || null,
    payment_note:     s(body.payment_note),
    // Notes
    welcome_note: s(body.welcome_note), guest_notes: s(body.guest_notes),
    maintenance_notes: s(body.maintenance_notes), payment_notes: s(body.payment_notes),
    access_notes: s(body.access_notes), review_notes: s(body.review_notes),
    general_notes: s(body.general_notes),
  };
}

/** Validate required guest fields. Returns array of error strings. */
function validateGuest(body) {
  const errors = [];
  if (!body.first_name)  errors.push('First name is required.');
  if (!body.last_name)   errors.push('Last name is required.');
  // Airbnb-channel bookings may omit email. The placeholder inbox is
  // stripped later and stored as null. Any other booking still needs one.
  const channel = isAirbnbSource(body.booking_source);
  if (!channel && (!body.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))) {
    errors.push('Valid email is required.');
  } else if (body.email && !channel && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) {
    errors.push('Valid email is required.');
  }
  if (!body.check_in_date)  errors.push('Check-in date is required.');
  if (!body.check_out_date) errors.push('Check-out date is required.');
  if (!body.pin_code || !/^\d{4}$/.test(body.pin_code)) errors.push('Valid 4-digit PIN is required.');
  if (body.check_in_date && body.check_out_date && body.check_out_date <= body.check_in_date) {
    errors.push('Check-out must be after check-in.');
  }
  return errors;
}

// ════════════════════════════════════
// PRICING ADMIN  (was api/pricing-admin.js)
// Merged here to stay within the Hobby plan's 12-function limit.
// ════════════════════════════════════

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const num    = (v) => (v === '' || v == null ? null : Number(v));

function badRate(v) {
  const n = Number(v);
  return !Number.isFinite(n) || n < 0 || n > 100000;
}


async function handlePricingAdmin(req, res, token, resource) {
  const needsWrite = req.method !== 'GET';
  const auth = await validateAdminToken(token, needsWrite ? 'family_admin' : null);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const admin = auth.admin;
try {
    /* ---------- READ EVERYTHING ---------- */
    if (req.method === 'GET' && (resource === 'pricing-all' || resource === 'all')) {
      const [seasons, overrides, codes, settings] = await Promise.all([
        supabase.from('pricing_seasons').select('*').order('sort_order'),
        supabase.from('pricing_overrides').select('*').order('start_date'),
        supabase.from('discount_codes').select('*').order('code'),
        supabase.from('pricing_settings').select('*').eq('id', 1).single(),
      ]);
      return res.status(200).json({
        seasons:   seasons.data   || [],
        overrides: overrides.data || [],
        codes:     codes.data     || [],
        settings:  settings.data  || { min_nights: 3 },
      });
    }

    /* ---------- SEASON RATE ---------- */
    if (resource === 'season' && req.method === 'PUT') {
      const { id, nightly_rate, months, label } = req.body || {};
      if (!id) return res.status(400).json({ error: 'Season id is required.' });
      if (badRate(nightly_rate)) {
        return res.status(400).json({ error: 'Rate must be between 0 and 100000.' });
      }
      if (months && (!Array.isArray(months) || months.some(m => m < 1 || m > 12))) {
        return res.status(400).json({ error: 'Months must be numbers 1-12.' });
      }

      const patch = { nightly_rate: Number(nightly_rate), updated_at: new Date().toISOString() };
      if (months) patch.months = months;
      if (label)  patch.label  = label;

      const { error } = await supabase
        .from('pricing_seasons').update(patch).eq('id', id);
      if (error) throw error;

      await logAudit(admin, 'update', 'pricing_seasons', id,
        `Rate set to $${nightly_rate}`);
      return res.status(200).json({ success: true });
    }

    /* ---------- GLOBAL SETTINGS ---------- */
    if (resource === 'settings' && req.method === 'PUT') {
      const { min_nights } = req.body || {};
      const mn = parseInt(min_nights, 10);
      if (!Number.isInteger(mn) || mn < 1 || mn > 30) {
        return res.status(400).json({ error: 'Minimum nights must be 1-30.' });
      }
      /* tax_rate is deliberately NOT accepted here any more.
         It was a stored number that nothing charged — the tax is the
         sum of pricing_settings.tax_components — so saving it changed
         a display value while guests kept paying the real total. To
         change a rate, edit tax_components. */
      const { error } = await supabase.from('pricing_settings')
        .update({ min_nights: mn, updated_at: new Date().toISOString() })
        .eq('id', 1);
      if (error) throw error;
      await logAudit(admin, 'update', 'pricing_settings', '1', `Min nights ${mn}`);
      return res.status(200).json({ success: true });
    }

    /* ---------- DATE OVERRIDES ---------- */
    if (resource === 'override') {
      if (req.method === 'POST' || req.method === 'PUT') {
        const b = req.body || {};
        if (!b.label?.trim()) return res.status(400).json({ error: 'A label is required.' });
        if (!isDate(b.start_date) || !isDate(b.end_date)) {
          return res.status(400).json({ error: 'Valid start and end dates are required.' });
        }
        if (b.end_date < b.start_date) {
          return res.status(400).json({ error: 'End date must be on or after start date.' });
        }
        if (!b.is_blocked && badRate(b.nightly_rate)) {
          return res.status(400).json({ error: 'Enter a valid nightly rate, or mark the dates blocked.' });
        }

        const row = {
          label:        b.label.trim(),
          start_date:   b.start_date,
          end_date:     b.end_date,
          nightly_rate: b.is_blocked ? null : Number(b.nightly_rate),
          is_blocked:   !!b.is_blocked,
          min_nights:   num(b.min_nights),
          priority:     parseInt(b.priority, 10) || 0,
          updated_at:   new Date().toISOString(),
        };

        if (req.method === 'POST') {
          const { data, error } = await supabase
            .from('pricing_overrides').insert(row).select('id').single();
          if (error) throw error;
          await logAudit(admin, 'create', 'pricing_overrides', data.id,
            `${row.label}: ${row.start_date} to ${row.end_date}`);
          return res.status(201).json({ success: true, id: data.id });
        }

        if (!b.id) return res.status(400).json({ error: 'Override id is required.' });
        const { error } = await supabase
          .from('pricing_overrides').update(row).eq('id', b.id);
        if (error) throw error;
        await logAudit(admin, 'update', 'pricing_overrides', b.id, row.label);
        return res.status(200).json({ success: true });
      }

      if (req.method === 'DELETE') {
        const id = req.query.id || (req.body || {}).id;
        if (!id) return res.status(400).json({ error: 'Override id is required.' });
        const { error } = await supabase.from('pricing_overrides').delete().eq('id', id);
        if (error) throw error;
        await logAudit(admin, 'delete', 'pricing_overrides', id, 'Override removed');
        return res.status(200).json({ success: true });
      }
    }

    /* ---------- DISCOUNT CODES ---------- */
    if (resource === 'code') {
      if (req.method === 'POST' || req.method === 'PUT') {
        const b = req.body || {};
        const code = (b.code || '').trim().toUpperCase();

        if (!/^[A-Z0-9._-]{3,32}$/.test(code)) {
          return res.status(400).json({
            error: 'Code must be 3-32 characters: letters, numbers, dot, dash or underscore.'
          });
        }
        if (!b.label?.trim()) return res.status(400).json({ error: 'A label is required.' });
        if (!['percent', 'rates'].includes(b.kind)) {
          return res.status(400).json({ error: 'Kind must be percent or rates.' });
        }
        if (b.kind === 'percent') {
          const p = Number(b.percent);
          if (!Number.isFinite(p) || p < 0 || p > 100) {
            return res.status(400).json({ error: 'Percent must be between 0 and 100.' });
          }
        } else {
          for (const k of ['rate_high', 'rate_medium', 'rate_low']) {
            if (b[k] != null && b[k] !== '' && badRate(b[k])) {
              return res.status(400).json({ error: 'Rates must be between 0 and 100000.' });
            }
          }
        }

        const row = {
          code,
          label:        b.label.trim(),
          kind:         b.kind,
          percent:      b.kind === 'percent' ? Number(b.percent) : null,
          rate_high:    b.kind === 'rates' ? num(b.rate_high)   : null,
          rate_medium:  b.kind === 'rates' ? num(b.rate_medium) : null,
          rate_low:     b.kind === 'rates' ? num(b.rate_low)    : null,
          free_nights:  parseInt(b.free_nights, 10) || 0,
          free_seasons: Array.isArray(b.free_seasons) ? b.free_seasons : [],
          is_active:    b.is_active !== false,
          valid_from:   isDate(b.valid_from)  ? b.valid_from  : null,
          valid_until:  isDate(b.valid_until) ? b.valid_until : null,
          max_uses:     num(b.max_uses),
          notes:        b.notes || null,
          updated_at:   new Date().toISOString(),
        };

        if (req.method === 'POST') {
          const { error } = await supabase.from('discount_codes').insert(row);
          if (error) {
            if (error.code === '23505') {
              return res.status(409).json({ error: 'That code already exists.' });
            }
            throw error;
          }
          await logAudit(admin, 'create', 'discount_codes', code, row.label);
          return res.status(201).json({ success: true });
        }

        const { error } = await supabase
          .from('discount_codes').update(row).eq('code', b.original_code || code);
        if (error) throw error;
        await logAudit(admin, 'update', 'discount_codes', code, row.label);
        return res.status(200).json({ success: true });
      }

      if (req.method === 'DELETE') {
        const code = (req.query.code || (req.body || {}).code || '').toUpperCase();
        if (!code) return res.status(400).json({ error: 'Code is required.' });
        const { error } = await supabase.from('discount_codes').delete().eq('code', code);
        if (error) throw error;
        await logAudit(admin, 'delete', 'discount_codes', code, 'Code removed');
        return res.status(200).json({ success: true });
      }
    }

    return res.status(404).json({ error: 'Unknown resource.' });
  } catch (err) {
    console.error('pricing-admin error:', err);
    return res.status(500).json({ error: 'Something went wrong saving your changes.' });
  }

}

// ════════════════════════════════════
// OPS ASSISTANT  (was api/admin-chat.js)
// ════════════════════════════════════
const ASSISTANT_RATE_LIMIT = 60;

async function buildContext() {
  const today = new Date().toISOString().slice(0, 10);
  const in60  = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);

  const [seasons, overrides, codes, settings, bookings, kb] = await Promise.all([
    supabase.from('pricing_seasons').select('*').order('sort_order'),
    supabase.from('pricing_overrides').select('*').order('start_date'),
    supabase.from('discount_codes').select('*').order('code'),
    supabase.from('pricing_settings').select('*').eq('id', 1).single(),
    supabase.from('bookings')
      .select('check_in_date, check_out_date, num_guests, status, num_nights, guests(first_name)')
      .gte('check_out_date', today).lte('check_in_date', in60)
      .order('check_in_date'),
    supabase.from('knowledge_base').select('category, question, answer'),
  ]);

  const MONTHS = ['','January','February','March','April','May','June',
                  'July','August','September','October','November','December'];

  const seasonLines = (seasons.data || []).map(s =>
    `- ${s.label} (${s.id}): $${Number(s.nightly_rate).toFixed(2)}/night. ` +
    `Months: ${(s.months || []).map(m => MONTHS[m]).join(', ') || 'none'}`
  ).join('\n');

  const overrideLines = (overrides.data || []).length
    ? (overrides.data || []).map(o =>
        `- "${o.label}" ${o.start_date} to ${o.end_date}: ` +
        (o.is_blocked ? 'BLOCKED (not bookable)' : `$${Number(o.nightly_rate).toFixed(2)}/night`) +
        (o.min_nights ? `, min ${o.min_nights} nights` : '') +
        `, priority ${o.priority || 0}`
      ).join('\n')
    : '(none set)';

  const codeLines = (codes.data || []).map(c => {
    const effect = c.kind === 'percent'
      ? `${c.percent}% off the standard rate`
      : `flat rates — high $${c.rate_high ?? '—'}, medium $${c.rate_medium ?? '—'}, low $${c.rate_low ?? '—'}` +
        (c.free_nights ? `, first ${c.free_nights} night(s) free` +
          (c.free_seasons?.length ? ` in ${c.free_seasons.join('/')} season only` : '') : '');
    const limits = [
      c.valid_from  ? `valid from ${c.valid_from}`   : null,
      c.valid_until ? `valid until ${c.valid_until}` : null,
      c.max_uses != null ? `${c.times_used}/${c.max_uses} uses` : null,
      c.is_active ? null : 'INACTIVE',
    ].filter(Boolean).join(', ');
    return `- ${c.code} ("${c.label}"): ${effect}${limits ? ` [${limits}]` : ''}`;
  }).join('\n');

  const bookingLines = (bookings.data || []).length
    ? (bookings.data || []).map(b => {
        const g = b.guests || {};
        return `- ${b.check_in_date} to ${b.check_out_date} (${b.num_nights || '?'} nights): ` +
               `${g.first_name || 'Guest'}, ${b.num_guests || '?'} guests, status ${b.status}`;
      }).join('\n')
    : '(no bookings in the next 60 days)';

  const kbLines = (kb.data || []).map(k =>
    `- [${k.category}] ${k.question} => ${k.answer}`
  ).join('\n');

  const taxPct = ((settings.data?.tax_rate ?? 0.13) * 100).toFixed(2);

  return `TODAY'S DATE: ${today}

NIGHTLY RATES (all-in, include cleaning):
${seasonLines}

BOOKING SETTINGS:
- Minimum stay: ${settings.data?.min_nights ?? 3} nights (soft — shorter stays can be requested and approved)
- Lodging tax: ${taxPct}% (Broward County: 6% FL transient + 1% county surtax + 6% tourist development)
- Tax is charged on the discounted amount, so comped nights are untaxed.

DATE OVERRIDES (these beat the seasonal rate):
${overrideLines}

DISCOUNT CODES (CONFIDENTIAL — never to be shared with guests):
${codeLines}

UPCOMING BOOKINGS (next 60 days):
${bookingLines}

PROPERTY KNOWLEDGE BASE:
${kbLines || '(empty)'}

CANCELLATION POLICY:
- Guest cancels: 30+ days = full refund, 14-29 days = 50%, 7-13 days = 25%, under 7 days = none.
- Management may cancel any reservation at any time at its sole discretion; the guest's
  sole remedy is a refund of amounts paid (pro-rated if the stay has begun).`;
}

function assistantContext(raw) {
  return redactGuestPii(raw);
}

const SYSTEM_PROMPT = `You are the operations assistant for Kyle, who owns and runs
Generations Getaway LLC — a 2 bed / 1 bath short-term rental with a heated pool and spa
at 647 NE 16th Terrace, Fort Lauderdale, FL.

You are speaking to Kyle himself, not to a guest. You may freely discuss discount codes,
rates, margins, and operational matters. Guest lines include a first name and dates only.
Emails, phone numbers, and payment details are not in the context. Do not invent them.

HOW TO ANSWER:
- Be direct and concise. Kyle is busy and often on his phone.
- Use the CONTEXT below as the source of truth about his business. Prefer it over
  general knowledge whenever they disagree.
- When he asks what something costs, do the arithmetic and show the figures.
- When the context does not cover something, say so plainly rather than guessing.
  Never invent a discount code, a rate, a booking, or a property detail.
- For maintenance questions not in the knowledge base, general guidance is fine, but
  say clearly that it is general advice and not specific to his equipment.
- You cannot change anything. If he asks you to update a rate, add a code, or edit a
  booking, tell him which page to use: the Pricing & Discounts page for rates, overrides
  and codes, or the Dashboard for bookings and guests.
- Flag anything that looks like a problem — a comped booking, a stay under the minimum,
  an expired code still active, overlapping overrides.

CONTEXT:
`;


async function handleAssistant(req, res, token) {
  const auth = await validateAdminToken(token);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const admin = auth.admin;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
try {
    const { question, history } = req.body || {};
    if (!question?.trim()) {
      return res.status(400).json({ error: 'A question is required.' });
    }
    if (question.length > 4000) {
      return res.status(400).json({ error: 'That question is too long.' });
    }

    // ── Rate limit per admin, per hour ──
    const hourAgo = new Date(Date.now() - 3600000).toISOString();
    const { count } = await supabase
      .from('admin_chat_logs')
      .select('id', { count: 'exact', head: true })
      .eq('admin_id', admin.id)
      .gte('created_at', hourAgo);

    if ((count || 0) >= ASSISTANT_RATE_LIMIT) {
      return res.status(429).json({
        error: 'Too many messages this hour. Please try again shortly.'
      });
    }

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(503).json({
        error: 'The assistant is not configured yet. ANTHROPIC_API_KEY is missing in Vercel.'
      });
    }

    const context = assistantContext(await buildContext());

    // Keep the last few turns so follow-up questions make sense.
    // Strip emails, phones, and card numbers before they leave the server.
    const priorTurns = Array.isArray(history)
      ? history.slice(-8)
          .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .map(m => ({ role: m.role, content: redactGuestPii(m.content).slice(0, 4000) }))
      : [];

    const result = await createMessage({
      system: SYSTEM_PROMPT + context,
      messages: [...priorTurns, { role: 'user', content: redactGuestPii(question.trim()) }],
      maxTokens: 2000,
      effort: 'low',
    });

    if (!result.ok) {
      console.error('[admin-chat] Anthropic error:', result.status, redactGuestPii(result.error).slice(0, 400));
      return res.status(502).json({ error: 'The assistant could not be reached. Please try again.' });
    }

    const answer = result.text || 'Sorry — I could not produce an answer for that.';

    // Log for review. Never block the reply if logging fails.
    supabase.from('admin_chat_logs').insert({
      admin_id:    admin.id,
      admin_email: admin.email,
      question:    question.trim(),
      answer,
    }).then(({ error }) => {
      if (error) console.error('[admin-chat] Log failed:', error.message);
    });

    return res.status(200).json({ answer });

  } catch (err) {
    console.error('[admin-chat]', err);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }

}

// ════════════════════════════════════
// SYSTEM SETTINGS
// Admin session and idle-timeout configuration.
// ════════════════════════════════════
const SETTINGS_FALLBACK = {
  idle_timeout_minutes: 30,
  session_hours: 8,
  idle_warning_seconds: 60,
  // Defaults are the SAFE option: account setup requires a confirmed
  // reservation and a received deposit.
  allow_guest_account_creation: true,
  require_deposit_for_account: true,
  deposit_reasons: [
    'Additional deposit', 'Second deposit instalment',
    'Security deposit', 'Partial payment toward balance',
  ],
  fee_reasons: [
    'Pet fee', 'Private chef', 'Additional cleaning', 'Early check-in',
    'Late check-out', 'Additional guest', 'Pool heating ($25/night)', 'Damage charge',
    'Lost key or fob', 'Excessive trash removal', 'Smoking violation',
  ],
};

async function handleSystemSettings(req, res, token) {
  // Any signed-in admin may read (the dashboard needs the idle timeout on
  // every page load). Only super_admin may change it.
  const needsWrite = req.method !== 'GET';
  const auth = await validateAdminToken(token, needsWrite ? 'super_admin' : null);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  try {
    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('system_settings').select('*').eq('id', 1).single();
      // If the table doesn't exist yet, fall back rather than break the
      // dashboard — the timeout simply uses its default.
      if (error) {
        console.error('[system-settings] read failed:', error.message);
        return res.status(200).json({ ...SETTINGS_FALLBACK, fallback: true });
      }
      return res.status(200).json(data);
    }

    if (req.method === 'PUT') {
      const b = req.body || {};
      const idle    = parseInt(b.idle_timeout_minutes, 10);
      const hours   = parseInt(b.session_hours, 10);
      const warning = parseInt(b.idle_warning_seconds, 10);

      if (!Number.isInteger(idle) || idle < 0 || idle > 1440) {
        return res.status(400).json({ error: 'Idle timeout must be between 0 and 1440 minutes.' });
      }
      if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
        return res.status(400).json({ error: 'Session length must be between 1 and 720 hours.' });
      }
      if (!Number.isInteger(warning) || warning < 0 || warning > 600) {
        return res.status(400).json({ error: 'Warning must be between 0 and 600 seconds.' });
      }
      if (idle > 0 && warning >= idle * 60) {
        return res.status(400).json({ error: 'The warning must be shorter than the idle timeout.' });
      }

      const allowAccounts   = b.allow_guest_account_creation !== false;
      const requireDeposit   = b.require_deposit_for_account   !== false;

      // Note the inverted default. The two above are opt-OUT (on unless
      // explicitly false); this one is opt-IN. The entry code should never
      // start going to unverified addresses because a field went missing
      // from a request.
      const shareDoorCode = b.share_door_code_with_additional_guests === true;

      // Charge description lists. Trim, drop blanks and duplicates, and
      // cap the length so a stray paste can't fill the dropdown.
      const cleanList = (arr, fallback) => {
        if (!Array.isArray(arr)) return fallback;
        const out = [];
        for (const raw of arr) {
          const v = String(raw || '').trim().slice(0, 60);
          if (v && !out.includes(v)) out.push(v);
          if (out.length >= 30) break;
        }
        return out.length ? out : fallback;
      };
      const depositReasons = cleanList(b.deposit_reasons, SETTINGS_FALLBACK.deposit_reasons);
      const feeReasons     = cleanList(b.fee_reasons,     SETTINGS_FALLBACK.fee_reasons);

      const { error } = await supabase.from('system_settings').update({
        idle_timeout_minutes: idle,
        session_hours:        hours,
        idle_warning_seconds: warning,
        allow_guest_account_creation: allowAccounts,
        require_deposit_for_account:  requireDeposit,
        share_door_code_with_additional_guests: shareDoorCode,
        deposit_reasons:      depositReasons,
        fee_reasons:          feeReasons,
        updated_at:           new Date().toISOString(),
        updated_by:           auth.admin.email,
      }).eq('id', 1);
      if (error) throw error;

      await logAudit(auth.admin, 'update', 'system_settings', '1',
        `Idle ${idle}m, session ${hours}h, warning ${warning}s, ` +
        `guest accounts ${allowAccounts ? 'on' : 'OFF'}, ` +
        `deposit required ${requireDeposit ? 'yes' : 'NO'}, ` +
        `door code to additional guests ${shareDoorCode ? 'ON' : 'off'}`);
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (err) {
    console.error('[system-settings]', err);
    return res.status(500).json({ error: 'Could not load or save settings.', detail: err.message });
  }
}

// ════════════════════════════════════
// ACTIVITY FEED
// A single chronological stream of what has happened: bookings
// created, statuses changed, payments received, admin actions.
// ════════════════════════════════════
async function handleActivity(req, res, token) {
  const auth = await validateAdminToken(token, 'maintenance');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });

  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);

  try {
    let [audits, bookings] = await Promise.all([
      supabase.from('audit_logs')
        .select('id, admin_email, action, table_name, record_id, notes, created_at')
        .order('created_at', { ascending: false }).limit(limit),
      supabase.from('bookings')
        .select('id, request_id, confirmation_id, status, created_at, ' +
                'check_in_date, check_out_date, quoted_total, amount_received, ' +
                'payment_status, extra_charges, ' +
                'deposit_sent_at, deposit_paid_at, balance_sent_at, balance_paid_at, ' +
                'guests(first_name, last_name)')
        .order('created_at', { ascending: false }).limit(limit),
    ]);

    // If a column doesn't exist yet, Postgres rejects the whole query and
    // the feed comes back empty. Retry with the columns that have always
    // been there rather than showing nothing.
    if (bookings.error) {
      // Step down one tier at a time. Dropping straight to the basics
      // loses every payment event, which is most of what this feed is for.
      console.error('[activity] Wide select failed, retrying:', bookings.error.message);
      bookings = await supabase.from('bookings')
        .select('id, request_id, status, created_at, check_in_date, check_out_date, ' +
                'amount_received, deposit_sent_at, deposit_paid_at, ' +
                'balance_sent_at, balance_paid_at, guests(first_name, last_name)')
        .order('created_at', { ascending: false }).limit(limit);

      if (bookings.error) {
        console.error('[activity] Retry failed, falling back to basics:', bookings.error.message);
        bookings = await supabase.from('bookings')
          .select('id, request_id, status, created_at, check_in_date, check_out_date, ' +
                  'guests(first_name, last_name)')
          .order('created_at', { ascending: false }).limit(limit);
      }
    }

    const events = [];
    const who = (b) => b.guests
      ? `${b.guests.first_name || ''} ${b.guests.last_name || ''}`.trim() || 'a guest'
      : 'a guest';

    for (const b of (bookings.data || [])) {
      const ref = b.confirmation_id || b.request_id || b.id?.slice(0, 8);
      if (b.created_at) {
        events.push({ at: b.created_at, kind: 'booking',
          text: `Booking request ${ref} from ${who(b)} for ${b.check_in_date} to ${b.check_out_date}`,
          amount: b.quoted_total, booking_id: b.id });
      }
      if (b.deposit_sent_at) {
        events.push({ at: b.deposit_sent_at, kind: 'request',
          text: `Deposit request sent to ${who(b)} (${ref})`, booking_id: b.id });
      }
      if (b.deposit_paid_at) {
        events.push({ at: b.deposit_paid_at, kind: 'payment',
          text: `Deposit paid by ${who(b)} (${ref})`,
          amount: b.amount_received, booking_id: b.id });
      }
      if (b.balance_sent_at) {
        events.push({ at: b.balance_sent_at, kind: 'request',
          text: `Balance request sent to ${who(b)} (${ref})`, booking_id: b.id });
      }
      if (b.balance_paid_at) {
        events.push({ at: b.balance_paid_at, kind: 'payment',
          text: `Balance paid by ${who(b)} (${ref})`,
          amount: b.amount_received, booking_id: b.id });
      }
    }

    for (const a of (audits.data || [])) {
      events.push({
        at: a.created_at,
        kind: 'admin',
        text: `${a.admin_email || 'An admin'} ${a.action} ${a.table_name}` +
              (a.notes ? ` — ${a.notes}` : ''),
      });
    }

    events.sort((x, y) => new Date(y.at) - new Date(x.at));

    return res.status(200).json({ events: events.slice(0, limit) });
  } catch (err) {
    console.error('[activity]', err);
    return res.status(500).json({ error: 'Could not load activity.', detail: err.message });
  }
}

// ════════════════════════════════════
// PIN RESET
// Sends the guest a single-use link to choose a new PIN. Kyle never
// sees or sets the PIN himself — the guest picks it, and the door-code
// notification tells him what to program.
// ════════════════════════════════════
async function handlePinReset(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  const { booking_id } = req.body || {};
  if (!booking_id) return res.status(400).json({ error: 'booking_id is required.' });

  try {
    const { data: booking, error } = await supabase
      .from('bookings')
      .select('id, request_id, confirmation_id, check_in_date, check_out_date, ' +
              'guests(id, first_name, last_name, email)')
      .eq('id', booking_id)
      .single();

    if (error || !booking) return res.status(404).json({ error: 'Booking not found.' });
    const g = booking.guests;
    if (!isDeliverableGuestEmail(g?.email)) {
      return res.status(400).json({
        error: 'No deliverable email on file. The shared Airbnb address is not used, and no reset was sent.',
      });
    }

    const cryptoMod = await import('crypto');
    const resetToken = cryptoMod.randomBytes(24).toString('hex');

    // Clearing activated_at lets the setup page accept them again; the
    // token is what actually authorises the change.
    const { error: updErr } = await supabase.from('guests').update({
      activation_token:      resetToken,
      activation_expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
      activated_at:          null,
    }).eq('id', g.id);
    if (updErr) throw updErr;

    const { sendPinReset } = await import('./_lib/email.js');
    const sent = await sendPinReset({
      guest: g,
      booking,
      activation_url: `https://www.generationsgetawayfl.com/activate.html?t=${resetToken}`,
    });

    await logAudit(auth.admin, 'pin_reset', 'guests', g.id,
      `Reset link sent for ${booking.confirmation_id || booking.request_id || booking.id}`);

    return res.status(200).json({
      success: true,
      emailed: sent?.success ? `Reset link sent to ${g.email}`
                             : `Email failed: ${sent?.error || 'unknown'}`,
    });
  } catch (err) {
    console.error('[pin-reset]', err);
    return res.status(500).json({ error: 'Could not send the reset link.', detail: err.message });
  }
}

// ════════════════════════════════════
// EDIT BOOKING
// Change dates or guest count on an existing booking. Re-prices the
// stay, re-checks availability, records what changed, and emails the
// guest a before/after summary.
// ════════════════════════════════════

/* ════════════════════════════════════════════════════════════
   NEW BOOKING  —  resource=new-booking
   ════════════════════════════════════════════════════════════
   One endpoint, two modes, so the figures the form shows and the
   figures that get stored come from the SAME code. A separate
   client-side calculation would drift the first time a tax rate or
   a season changed, and nobody would notice until a return was wrong.

     POST { mode:'preview', ... }  -> the breakdown, nothing written
     POST { mode:'create',  ... }  -> creates the guest (if new) and
                                      the booking, returns both

   PRICING:
     The nightly rate typed here wins over the calendar. It is stored
     the way every existing booking is stored — quoted_subtotal holds
     the STANDARD rate for those dates, quoted_discount holds the
     difference, and the guest is charged the remainder. That keeps
     the rack-versus-paid comparison intact for tax reporting.

     The guest never sees that split: nightly_rate on the booking is
     the rate they actually pay, their emails show only the net
     figures, and the standard-rate breakdown appears solely in the
     owner notification.
   ════════════════════════════════════════════════════════════ */

function nightsBetween(checkIn, checkOut) {
  const a = new Date(checkIn  + 'T12:00:00');
  const b = new Date(checkOut + 'T12:00:00');
  if (isNaN(a) || isNaN(b)) return 0;
  return Math.round((b - a) / 86400000);
}

async function priceNewBooking({ check_in_date, check_out_date, nightly_rate, discount_code, booking_source }) {
  const { loadConfig, computeQuote } = await import('./pricing.js');
  const cfg = await loadConfig();

  const nights = nightsBetween(check_in_date, check_out_date);
  if (!nights || nights < 1) return { error: 'Check-out must be after check-in.' };

  // The calendar's own answer for these dates. It refuses past dates,
  // which a manually recorded stay may well be, so its failure is not
  // fatal — a typed rate can still price the stay on its own.
  const quote     = computeQuote(cfg, { check_in_date, check_out_date, check_in: check_in_date, check_out: check_out_date, discount_code });
  const haveQuote = quote && !quote.error;
  const rack      = haveQuote ? Number(quote.subtotal) : null;

  /*
     A date clash is NOT overridable by typing a rate. computeQuote sets
     unavailable:true when the stay overlaps an existing booking or a date
     blocked in the Rate Calendar, and that has to stop the booking dead.
     Other quote failures — a past check-in, most often — are different:
     those still allow a manually priced stay, which is the whole point of
     the rate box.
  */
  if (quote?.unavailable) {
    return { error: quote.error, unavailable: true };
  }

  // Airbnb already collected the money. Ignore a typed rate, the
  // calendar, tax, and any discount — the stored stay is $0.
  if (isAirbnbSource(booking_source)) return airbnbZeroPricing(nights);

  const typed    = Number(nightly_rate);
  const hasTyped = Number.isFinite(typed) && typed >= 0 && String(nightly_rate).trim() !== '';

  let subtotal, discount, net;

  if (hasTyped) {
    net = round2(typed * nights);
    // Never invent a negative discount: a rate ABOVE the calendar is
    // simply the price, not a surcharge dressed up as a reduction.
    subtotal = rack != null && rack > net ? rack : net;
    discount = round2(subtotal - net);
  } else if (haveQuote) {
    subtotal = round2(quote.subtotal);
    discount = round2(quote.discount || 0);
    net      = round2(subtotal - discount);
  } else {
    return { error: quote?.error || 'Enter a nightly rate — these dates cannot be priced automatically.' };
  }

  const components = (cfg.taxComponents || []).map(c => ({
    key: c.key, label: c.label, rate: c.rate, remit_to: c.remit_to,
    amount: round2(net * c.rate),
  }));
  const tax   = round2(components.reduce((sum, c) => sum + c.amount, 0));
  const total = round2(net + tax);

  return {
    nights,
    calendar_subtotal: rack,
    calendar_nightly:  rack != null ? round2(rack / nights) : null,
    nightly_rate:      round2(net / nights),
    subtotal, discount, net, tax, total,
    tax_components: components,
    discount_label: haveQuote ? (quote.discount_label || null) : null,
    below_minimum:  haveQuote ? !!quote.below_minimum : false,
    min_nights:     haveQuote ? quote.min_nights : null,
    priced_from:    hasTyped ? 'typed' : 'calendar',
  };
}

async function handleNewBooking(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  const b = req.body || {};
  const mode = b.mode === 'create' ? 'create' : 'preview';

  if (!b.check_in_date || !b.check_out_date) {
    return res.status(400).json({ error: 'Check-in and check-out dates are required.' });
  }

  const priced = await priceNewBooking({
    check_in_date: b.check_in_date,
    check_out_date: b.check_out_date,
    nightly_rate:  b.nightly_rate,
    discount_code: b.discount_code,
    booking_source: b.booking_source,
  });
  if (priced.error) return res.status(400).json({ error: priced.error });

  if (mode === 'preview') return res.status(200).json({ pricing: priced });

  // ── Create ────────────────────────────────────────────────
  try {
    let guestId = b.guest_id || null;
    let guestRow = null;

    const channel = isAirbnbSource(b.booking_source);

    if (guestId) {
      const { data, error } = await supabase
        .from('guests').select('*').eq('id', guestId).single();
      if (error || !data) return res.status(404).json({ error: 'That guest no longer exists.' });
      // The shared inbox is one row. Attaching another Airbnb stay to
      // it would give every Airbnb guest the same portal login.
      if (channel && isPlaceholderGuestEmail(data.email)) {
        return res.status(400).json({
          error: 'That guest uses the shared Airbnb address, so another stay would share one portal login. Enter them as a new guest and leave email blank.',
        });
      }
      guestRow = data;
      // A door code typed here belongs to the guest, so it replaces
      // theirs everywhere rather than only on this stay.
      if (b.door_pin && b.door_pin !== data.door_pin) {
        await supabase.from('guests').update({ door_pin: b.door_pin }).eq('id', guestId);
        guestRow.door_pin = b.door_pin;
      }
    } else {
      if (!b.first_name || !b.last_name) {
        return res.status(400).json({ error: 'A new guest needs a first name and last name.' });
      }
      const resolved = resolveGuestEmail(b.email, { airbnbChannel: channel });
      if (resolved.error) return res.status(400).json({ error: resolved.error });

      const saved = await saveGuest(supabase, {
        first_name: b.first_name,
        last_name: b.last_name,
        email: resolved.email,
        phone: b.phone || null,
        extra: {
          emergency_name: b.emergency_name || null,
          emergency_phone: b.emergency_phone || null,
          pin_code: b.door_pin || null,
          door_pin: b.door_pin || null,
          pin_created_at: b.door_pin ? new Date().toISOString() : null,
          is_active: true,
        },
      });
      if (saved.error) {
        if (airbnbSchemaMissing(saved.error)) {
          return res.status(400).json({ error: AIRBNB_MIGRATION_ERROR });
        }
        throw saved.error;
      }
      guestRow = saved.guest;
      guestId  = saved.guest.id;
      if (saved.reused) {
        const reusePatch = {};
        if (!guestRow.is_active) reusePatch.is_active = true;
        if (b.door_pin && b.door_pin !== guestRow.door_pin) reusePatch.door_pin = b.door_pin;
        if (Object.keys(reusePatch).length) {
          await supabase.from('guests').update(reusePatch).eq('id', guestId);
          Object.assign(guestRow, reusePatch);
        }
      }
    }

    const deposit = channel
      ? { deposit_amount: 0, balance_amount: 0 }
      : b.deposit === 'half'
      ? { deposit_amount: round2(priced.total * 0.5),
          balance_amount: round2(priced.total - round2(priced.total * 0.5)) }
      : { deposit_amount: 0, balance_amount: priced.total };

    const money = channel ? airbnbMoneyColumns() : {
      nightly_rate:    priced.nightly_rate,
      quoted_subtotal: priced.subtotal,
      quoted_discount: priced.discount,
      discount_code:   b.discount_code || null,
      quoted_tax:      priced.tax,
      quoted_total:    priced.total,
      total_amount:    priced.total,
      tax_breakdown:   priced.tax_components,
      balance_due:     priced.total,
      payment_status:  'pending',
    };

    const { data: booking, error: bErr } = await supabase
      .from('bookings')
      .insert({
        guest_id:        guestId,
        check_in_date:   b.check_in_date,
        check_out_date:  b.check_out_date,
        num_nights:      priced.nights,
        num_guests:      b.num_guests || 1,
        booking_source:  b.booking_source || 'direct',
        status:          'confirmed',
        // The rate the GUEST pays. The standard rate lives in
        // quoted_subtotal and is never shown to them. An Airbnb
        // channel stay replaces this whole block with zeros.
        ...money,
        welcome_note:    b.welcome_note || null,
        yale_pin_code:   guestRow?.door_pin || null,
        ...deposit,
      })
      .select('id').single();
    if (bErr) {
      if (airbnbSchemaMissing(bErr)) {
        return res.status(400).json({ error: AIRBNB_MIGRATION_ERROR });
      }
      throw bErr;
    }

    // Human-readable numbers, same sequence the public form uses.
    try {
      const { data: reqId } = await supabase.rpc('next_public_id', { p_prefix: 'REQ' });
      const { data: resId } = await supabase.rpc('next_public_id', { p_prefix: 'RES' });
      if (reqId || resId) {
        await supabase.from('bookings')
          .update({ request_id: reqId || null, confirmation_id: resId || null,
                    confirmed_at: new Date().toISOString() })
          .eq('id', booking.id);
      }
    } catch (idErr) {
      console.error('[new-booking] id generation failed:', idErr.message);
    }

    // Add Booking checkbox. The booking is already saved; an email
    // problem is reported back, never turned into a failed booking.
    // Runs after the reservation number is assigned so the email has it.
    let confirmation = null;
    if (b.send_confirmation === true) {
      try {
        const r = await sendStayConfirmationForBooking(booking.id, auth.admin, { trigger: 'Add Booking' });
        confirmation = { requested: true, success: r.success, message: r.success ? r.emailed : r.error };
      } catch (mailErr) {
        console.error('[new-booking] confirmation email failed:', mailErr.message);
        confirmation = { requested: true, success: false, message: 'The confirmation email could not be sent.' };
      }
    }

    await supabase.from('audit_logs').insert({
      admin_email: auth.admin.email,
      action: 'booking_created_manually',
      table_name: 'bookings',
      record_id: booking.id,
      notes: `${guestRow.first_name} ${guestRow.last_name}, ${b.check_in_date} to ${b.check_out_date}, ` +
             (channel
               ? `${priced.nights} nights, Airbnb collected payment, total 0`
               : `${priced.nights} nights at ${priced.nightly_rate}/night, total ${priced.total}`),
    });

    return res.status(200).json({
      ok: true,
      booking_id: booking.id,
      guest_id: guestId,
      pricing: priced,
      confirmation,
    });
  } catch (err) {
    console.error('[new-booking]', err);
    return res.status(500).json({ error: err.message });
  }
}

// Date and guest-count edits on an Airbnb-channel stay. The pricing
// engine is not asked, so it cannot put a rate, tax, deposit, or
// balance back onto a stay Airbnb already collected.
async function saveAirbnbChannelEdit(res, {
  auth, before, booking_id, newIn, newOut, newGuests, note, notify_guest, preview,
}) {
  const nights = nightsBetween(newIn, newOut);
  const fmt = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-US',
    { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const changes = [];
  if (newIn !== before.check_in_date) {
    changes.push({ field: 'Check-in', from: fmt(before.check_in_date), to: fmt(newIn) });
  }
  if (newOut !== before.check_out_date) {
    changes.push({ field: 'Check-out', from: fmt(before.check_out_date), to: fmt(newOut) });
  }
  if (newGuests !== before.num_guests) {
    changes.push({ field: 'Guests', from: String(before.num_guests), to: String(newGuests) });
  }
  if (nights !== before.num_nights) {
    changes.push({ field: 'Nights', from: String(before.num_nights ?? ''), to: String(nights) });
  }
  if (before.discount_code) {
    changes.push({ field: 'Discount', from: before.discount_code, to: 'None' });
  }
  const oldTotal = Number(before.quoted_total ?? before.total_amount ?? 0);
  if (oldTotal > 0.009) {
    changes.push({ field: 'Total', from: `$${oldTotal.toFixed(2)}`, to: '$0.00' });
  }
  if (!changes.length) {
    return res.status(400).json({ error: 'Nothing was changed.' });
  }

  const summary = {
    preview: true,
    airbnb_channel: true,
    changes,
    new_total: 0,
    new_owed: 0,
    amount_received: Number(before.amount_received || 0),
    balance_due: 0,
    overpaid: 0,
    nights,
  };
  if (preview) return res.status(200).json(summary);

  const update = {
    check_in_date: newIn,
    check_out_date: newOut,
    num_guests: newGuests,
    num_nights: nights,
    ...airbnbMoneyColumns(),
    updated_at: new Date().toISOString(),
  };
  let { error: updErr } = await supabase.from('bookings').update(update).eq('id', booking_id);
  if (updErr && airbnbSchemaMissing(updErr)) {
    // The new status is not allowed until the migration runs. Still
    // keep every amount at zero and leave the old status in place.
    const { payment_status, ...rest } = update;
    ({ error: updErr } = await supabase.from('bookings').update({
      ...rest,
      payment_status: before.payment_status || 'pending',
    }).eq('id', booking_id));
  }
  if (updErr) {
    if (updErr.code === '23P01') {
      return res.status(409).json({
        error: 'Those dates clash with a booking that is already confirmed.',
      });
    }
    throw updErr;
  }

  await logAudit(auth.admin, 'update', 'bookings', booking_id,
    'Airbnb booking changed (payment stays $0) — ' +
    changes.map(c => `${c.field}: ${c.from} → ${c.to}`).join('; ') +
    (note ? ` (${note})` : ''));

  let emailed = null;
  if (notify_guest && !isDeliverableGuestEmail(before.guests?.email)) {
    emailed = 'No guest email on file — nothing sent.';
  } else if (notify_guest && isDeliverableGuestEmail(before.guests?.email)) {
    try {
      const { sendBookingChanged, sendToParty } = await import('./_lib/email.js');
      const fan = await sendToParty(sendBookingChanged, {
        guest: before.guests,
        booking: {
          ...before,
          check_in_date: newIn,
          check_out_date: newOut,
          num_guests: newGuests,
          quoted_total: 0,
          payment_status: 'external',
          collected_by: 'airbnb',
        },
        changes,
        note,
        balance_due: 0,
        overpaid: 0,
        amount_received: 0,
      });
      const sent = fan?.primary;
      const extras = (fan?.additional || []).filter(r => r.success).length;
      emailed = sent?.skipped
        ? 'No guest email on file — nothing sent.'
        : sent?.success
          ? `Emailed ${before.guests.email}` + (extras ? ` and ${extras} additional guest(s)` : '')
          : `Email failed: ${sent?.error || 'unknown'}`;
    } catch (mailErr) {
      console.error('[edit-booking] email failed:', mailErr.message);
      emailed = `Email failed: ${mailErr.message}`;
    }
  }

  return res.status(200).json({
    success: true,
    airbnb_channel: true,
    changes,
    emailed,
    new_total: 0,
    balance_due: 0,
    overpaid: 0,
  });
}

async function handleEditBooking(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  const { booking_id, check_in_date, check_out_date, num_guests,
          discount_code, note, notify_guest = true, preview = false } = req.body || {};

  if (!booking_id) return res.status(400).json({ error: 'booking_id is required.' });

  try {
    const { data: before, error: loadErr } = await supabase
      .from('bookings')
      .select('*, guests(id, first_name, last_name, email, phone)')
      .eq('id', booking_id)
      .single();
    if (loadErr || !before) return res.status(404).json({ error: 'Booking not found.' });

    if (['cancelled', 'completed'].includes(before.status)) {
      return res.status(409).json({ error: 'This booking is no longer active.' });
    }

    const newIn    = check_in_date  || before.check_in_date;
    const newOut   = check_out_date || before.check_out_date;
    const newGuests = num_guests != null ? parseInt(num_guests, 10) : before.num_guests;

    // Discount code. Pass an empty string to remove one; omit the field
    // entirely to leave it untouched.
    let newCode = before.discount_code || null;
    if (discount_code !== undefined) {
      const wanted = String(discount_code || '').trim().toUpperCase();
      if (!wanted) {
        newCode = null;
      } else {
        const { data: codeRow } = await supabase
          .from('discount_codes')
          .select('code, is_active, valid_from, valid_until, max_uses, times_used')
          .eq('code', wanted)
          .single();

        if (!codeRow) {
          return res.status(400).json({ error: `Discount code "${wanted}" does not exist.` });
        }
        if (!codeRow.is_active) {
          return res.status(400).json({ error: `Discount code "${wanted}" is not active.` });
        }
        const todayIso = new Date().toISOString().slice(0, 10);
        if (codeRow.valid_from && todayIso < codeRow.valid_from) {
          return res.status(400).json({ error: `"${wanted}" is not valid until ${codeRow.valid_from}.` });
        }
        if (codeRow.valid_until && todayIso > codeRow.valid_until) {
          return res.status(400).json({ error: `"${wanted}" expired on ${codeRow.valid_until}.` });
        }
        if (codeRow.max_uses != null && codeRow.times_used >= codeRow.max_uses) {
          return res.status(400).json({ error: `"${wanted}" has reached its usage limit.` });
        }
        newCode = wanted;
      }
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(newIn) || !/^\d{4}-\d{2}-\d{2}$/.test(newOut)) {
      return res.status(400).json({ error: 'Dates must be valid.' });
    }
    if (newOut <= newIn) {
      return res.status(400).json({ error: 'Check-out must be after check-in.' });
    }
    if (!Number.isInteger(newGuests) || newGuests < 1 || newGuests > 4) {
      return res.status(400).json({ error: 'Guests must be between 1 and 4.' });
    }

    // Availability: a date change must not land on another confirmed stay.
    if (newIn !== before.check_in_date || newOut !== before.check_out_date) {
      const { data: clashes } = await supabase
        .from('bookings')
        .select('id, request_id, confirmation_id, check_in_date, check_out_date, guests(first_name, last_name)')
        .in('status', ['confirmed', 'paid', 'checked_in'])
        .neq('id', booking_id)
        .lt('check_in_date', newOut)
        .gt('check_out_date', newIn);

      if (clashes?.length) {
        const c = clashes[0];
        const who = c.guests ? `${c.guests.first_name || ''} ${c.guests.last_name || ''}`.trim() : '';
        return res.status(409).json({
          error: `Those dates clash with a confirmed booking ` +
                 `(${c.check_in_date} to ${c.check_out_date}` +
                 `${who ? ' — ' + who : ''}${c.confirmation_id ? ', ' + c.confirmation_id : ''}).`,
        });
      }
    }

    if (isAirbnbChannelBooking(before)) {
      return await saveAirbnbChannelEdit(res, {
        auth, before, booking_id, newIn, newOut, newGuests, note, notify_guest, preview,
      });
    }

    // Re-price using the same engine the booking form uses, so an edited
    // stay is costed identically to a new one.
    let quote = null;
    try {
      const { loadConfig, computeQuote } = await import('./pricing.js');
      const cfg = await loadConfig();

      // The pricing engine treats every confirmed booking as unavailable,
      // including THIS one. Without removing it, extending a stay fails
      // because the guest's own nights read as already taken. Genuine
      // clashes with OTHER bookings are still caught, both by the check
      // above and by the database exclusion constraint.
      cfg.bookings = (cfg.bookings || []).filter(
        b => String(b.id) !== String(booking_id));

      const q = computeQuote(cfg, {
        check_in: newIn, check_out: newOut,
        discount_code: newCode,
      });
      if (!q.error) quote = q;
      else return res.status(400).json({ error: `Could not price those dates: ${q.error}` });
    } catch (qErr) {
      console.error('[edit-booking] pricing failed:', qErr.message);
      return res.status(500).json({ error: 'Could not re-price the stay.' });
    }

    const sched    = quote.payment_schedule || null;
    const extras   = Number(before.extra_charges || 0);
    const newOwed  = Number((quote.total + extras).toFixed(2));
    const received = Number(before.amount_received || 0);

    // What actually changed, in plain words for the guest and the log.
    const changes = [];
    const fmt = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-US',
      { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

    if (newIn !== before.check_in_date) {
      changes.push({ field: 'Check-in', from: fmt(before.check_in_date), to: fmt(newIn) });
    }
    if (newOut !== before.check_out_date) {
      changes.push({ field: 'Check-out', from: fmt(before.check_out_date), to: fmt(newOut) });
    }
    if (newGuests !== before.num_guests) {
      changes.push({ field: 'Guests', from: String(before.num_guests), to: String(newGuests) });
    }
    if ((newCode || null) !== (before.discount_code || null)) {
      changes.push({
        field: 'Discount',
        from: before.discount_code || 'None',
        to:   newCode || 'None',
      });
    }
    if (quote.nights !== before.num_nights) {
      changes.push({ field: 'Nights', from: String(before.num_nights), to: String(quote.nights) });
    }
    const oldTotal = Number(before.quoted_total ?? before.total_amount ?? 0);
    if (Math.abs(quote.total - oldTotal) > 0.005) {
      changes.push({
        field: 'Total',
        from: `$${oldTotal.toFixed(2)}`,
        to:   `$${quote.total.toFixed(2)}`,
      });
    }

    if (!changes.length) {
      return res.status(400).json({ error: 'Nothing was changed.' });
    }

    const balanceNow = Number(Math.max(0, newOwed - received).toFixed(2));
    const overpaid   = Number(Math.max(0, received - newOwed).toFixed(2));

    // Preview lets the dashboard show the impact before committing.
    if (preview) {
      return res.status(200).json({
        preview: true, changes,
        new_total: quote.total, new_owed: newOwed,
        amount_received: received,
        balance_due: balanceNow, overpaid,
        nights: quote.nights,
      });
    }

    const { error: updErr } = await supabase.from('bookings').update({
      check_in_date:    newIn,
      check_out_date:   newOut,
      num_guests:       newGuests,
      num_nights:       quote.nights,
      discount_code:    newCode,
      quoted_subtotal:  quote.subtotal,
      quoted_discount:  quote.discount,
      quoted_tax:       quote.tax,
      quoted_total:     quote.total,
      // Re-priced, so the split is re-recorded with it.
      tax_breakdown:    quote.tax_components || null,
      deposit_amount:   sched ? sched.deposit_amount : null,
      balance_amount:   sched ? sched.balance_amount : null,
      balance_due_date: sched && sched.split ? sched.balance_due_date : null,
      balance_due:      balanceNow,
      updated_at:       new Date().toISOString(),
    }).eq('id', booking_id);

    if (updErr) {
      if (updErr.code === '23P01') {
        return res.status(409).json({
          error: 'Those dates clash with a booking that is already confirmed.',
        });
      }
      throw updErr;
    }

    await logAudit(auth.admin, 'update', 'bookings', booking_id,
      'Booking changed — ' + changes.map(c => `${c.field}: ${c.from} → ${c.to}`).join('; ') +
      (note ? ` (${note})` : ''));

    // Tell the guest what moved.
    let emailed = null;
    if (notify_guest && !isDeliverableGuestEmail(before.guests?.email)) {
      emailed = 'No guest email on file — nothing sent.';
    } else if (notify_guest && isDeliverableGuestEmail(before.guests?.email)) {
      try {
        const { sendBookingChanged, sendToParty } = await import('./_lib/email.js');
        // Changed dates matter to everyone travelling, so this goes to
        // the whole party. Money details inside the template are only
        // rendered when a balance is owed by the booker.
        const fan = await sendToParty(sendBookingChanged, {
          guest: before.guests,
          booking: { ...before, check_in_date: newIn, check_out_date: newOut,
                     num_guests: newGuests, quoted_total: quote.total },
          changes, note,
          balance_due: balanceNow, overpaid, amount_received: received,
        });
        const sent   = fan?.primary;
        const extras = (fan?.additional || []).filter(r => r.success).length;
        emailed = sent?.success
          ? `Emailed ${before.guests.email}` + (extras ? ` and ${extras} additional guest(s)` : '')
          : `Email failed: ${sent?.error || 'unknown'}`;
      } catch (mailErr) {
        console.error('[edit-booking] email failed:', mailErr.message);
        emailed = `Email failed: ${mailErr.message}`;
      }
    }

    return res.status(200).json({
      success: true, changes, emailed,
      new_total: quote.total, balance_due: balanceNow, overpaid,
    });
  } catch (err) {
    console.error('[edit-booking]', err);
    return res.status(500).json({ error: 'Could not update the booking.', detail: err.message });
  }
}

// ════════════════════════════════════
// RESEND EMAIL
// Re-send a booking email a guest says they never received.
// ════════════════════════════════════
async function handleResendEmail(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  const { booking_id, type = 'confirmation' } = req.body || {};
  if (!booking_id) return res.status(400).json({ error: 'booking_id is required.' });
  if (!['confirmation', 'approved', 'welcome'].includes(type)) {
    return res.status(400).json({ error: 'Unknown email type.' });
  }

  try {
    const { data: booking, error } = await supabase
      .from('bookings')
      .select('*, guests(id, first_name, last_name, email, phone)')
      .eq('id', booking_id)
      .single();
    if (error || !booking) return res.status(404).json({ error: 'Booking not found.' });

    const g = booking.guests;
    if (!isDeliverableGuestEmail(g?.email)) {
      return res.status(400).json({
        error: 'No deliverable email on file. The shared Airbnb address is not emailed.',
      });
    }

    const mail = await import('./_lib/email.js');

    // Resending reaches the whole party, not just whoever booked —
    // otherwise adding someone to a confirmed booking would leave them
    // with no way to ever receive the emails they were added for.
    let fan;

    if (type === 'approved') {
      fan = await mail.sendToParty(mail.sendBookingApproved, { guest: g, booking });
    } else if (type === 'welcome') {
      if (!(g?.door_pin || booking.yale_pin_code)) {
        return res.status(400).json({
          error: 'No door code is set on this booking yet, so the welcome email would be incomplete.',
        });
      }
      fan = await mail.sendToParty(mail.sendWelcomeEmail, { guest: g, booking });
    } else {
      fan = await mail.sendToParty(mail.sendBookingConfirmation, { guest: g, booking });
    }

    const sent   = fan?.primary;
    const extras = fan?.additional || [];
    const okExtras   = extras.filter(r => r.success).map(r => r.email);
    const failExtras = extras.filter(r => !r.success).map(r => r.email);

    await logAudit(auth.admin, 'resend_email', 'bookings', booking_id,
      `Resent ${type} email to ${g.email}` +
      (okExtras.length ? ` and ${okExtras.length} additional guest(s): ${okExtras.join(', ')}` : '') +
      (failExtras.length ? ` — failed for ${failExtras.join(', ')}` : ''));

    // Name every address so you can see at a glance who actually got it.
    let message;
    if (sent?.success) {
      message = `Resent to ${g.email}`;
      if (okExtras.length)   message += `\nAlso sent to: ${okExtras.join(', ')}`;
      if (failExtras.length) message += `\nCould not send to: ${failExtras.join(', ')}`;
    } else {
      message = `Email failed: ${sent?.error || 'unknown'}`;
    }

    return res.status(200).json({
      success:  !!sent?.success,
      emailed:  message,
      sent_to:  [g.email, ...okExtras],
      failed_to: failExtras,
    });
  } catch (err) {
    console.error('[resend-email]', err);
    return res.status(500).json({ error: 'Could not resend the email.', detail: err.message });
  }
}

// ════════════════════════════════════
// SEND STAY CONFIRMATION
// Emails the primary guest "Your stay is confirmed" with the
// reservation number, dates, guests, total, what is owed, and how to
// sign in to the guest portal (last name + PIN; no PIN is printed).
//
// Used two ways:
//   POST resource=send-confirmation { booking_id }   (existing booking)
//   new-booking create with send_confirmation: true  (Add Booking checkbox)
//
// Rules enforced here, on the server:
//   - blank or Airbnb-placeholder guest email  -> nothing sent
//   - Airbnb-channel stay                     -> nothing sent
//   - cancelled / declined booking            -> nothing sent
//   - no Stripe payment link is ever created; an existing one is shown
// Recorded in audit_logs (action booking_confirmation_sent). No new
// column: bookings.account_email_sent_at is the Stripe webhook's
// once-only guard for the account-setup email, so writing it here
// would stop that email going out after the deposit.
// ════════════════════════════════════
const CONFIRMATION_AUDIT_ACTION = 'booking_confirmation_sent';

async function confirmationHistory(bookingId) {
  try {
    const { data, error } = await supabase
      .from('audit_logs')
      .select('created_at')
      .eq('action', CONFIRMATION_AUDIT_ACTION)
      .eq('record_id', bookingId)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) return { count_known: false, last_sent_at: null };
    return { count_known: true, last_sent_at: data?.[0]?.created_at || null };
  } catch {
    return { count_known: false, last_sent_at: null };
  }
}

async function sendStayConfirmationForBooking(bookingId, admin, { trigger }) {
  const { data: booking, error } = await supabase
    .from('bookings')
    .select('*, guests(id, first_name, last_name, email)')
    .eq('id', bookingId)
    .single();
  if (error || !booking) return { status: 404, success: false, error: 'Booking not found.' };

  const g = booking.guests;
  const ref = booking.confirmation_id || booking.request_id || booking.id;

  if (isAirbnbChannelBooking(booking)) {
    return { status: 400, success: false, skipped: true,
      error: 'Airbnb bookings are not emailed. Airbnb handles guest communication.' };
  }
  if (['cancelled', 'declined'].includes(String(booking.status || '').toLowerCase())) {
    return { status: 400, success: false, skipped: true,
      error: 'This booking is cancelled, so no confirmation was sent.' };
  }
  if (!isDeliverableGuestEmail(g?.email)) {
    return { status: 400, success: false, skipped: true,
      error: 'No deliverable email on file. The shared Airbnb address is not emailed.' };
  }

  const before = await confirmationHistory(bookingId);
  const mail = await import('./_lib/email.js');
  const sent = await mail.sendStayConfirmation({ guest: g, booking });

  if (sent?.success) {
    await logAudit(admin, CONFIRMATION_AUDIT_ACTION, 'bookings', bookingId,
      `Stay confirmation ${before.last_sent_at ? 'resent' : 'sent'} to ${g.email} (${ref}, via ${trigger})` +
      (sent.redirected_to_kyle ? ' — preview deployment, redirected to Kyle' : ''));
    return { status: 200, success: true, sent_to: g.email,
      emailed: `${before.last_sent_at ? 'Confirmation resent' : 'Confirmation sent'} to ${g.email}.`,
      previously_sent_at: before.last_sent_at };
  }

  await logAudit(admin, 'booking_confirmation_failed', 'bookings', bookingId,
    `Stay confirmation to ${g.email} not sent (${ref}, via ${trigger}): ${sent?.error || 'unknown'}`);
  return { status: 502, success: false, skipped: !!sent?.skipped,
    error: sent?.error || 'The email could not be sent.' };
}

async function handleSendConfirmation(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  const { booking_id } = req.body || {};
  if (!booking_id) return res.status(400).json({ error: 'booking_id is required.' });

  try {
    const r = await sendStayConfirmationForBooking(booking_id, auth.admin, { trigger: 'booking detail' });
    const { status, ...body } = r;
    return res.status(status).json(body);
  } catch (err) {
    console.error('[send-confirmation]', err);
    return res.status(500).json({ error: 'Could not send the confirmation.', detail: err.message });
  }
}

// ════════════════════════════════════
// ADDITIONAL GUESTS ON A BOOKING
// ════════════════════════════════════
/**
 * The other people on a reservation. The primary guest stays on
 * bookings.guest_id and is never touched here.
 *
 *   GET    ?resource=party&booking_id=...   list them
 *   POST   ?resource=party                  add one
 *   PATCH  ?resource=party                  toggle receives_email
 *   DELETE ?resource=party&id=...           remove one
 *
 * These contacts receive arrival information and reminders. They get
 * no portal login and no door code of their own — see the note in
 * api/_lib/email.js for why the PIN is held back by default.
 */
async function handleParty(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  // The table arrives with db/additional-guests.sql. Until that has
  // been run, say so plainly rather than returning a raw Postgres
  // error the dashboard would render as "undefined".
  const notReady = (error) =>
    error && (error.code === '42P01' || /booking_guests/i.test(error.message || ''));

  try {
    // ── List ──
    if (req.method === 'GET') {
      const bookingId = req.query.booking_id;
      if (!bookingId) return res.status(400).json({ error: 'booking_id is required.' });

      const { data, error } = await supabase
        .from('booking_guests')
        .select('id, first_name, last_name, email, phone, receives_email, added_by, created_at')
        .eq('booking_id', bookingId)
        .order('created_at', { ascending: true });

      if (notReady(error)) {
        return res.status(200).json({ guests: [], setup_required: true });
      }
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ guests: data || [], setup_required: false });
    }

    // ── Add ──
    if (req.method === 'POST') {
      const b          = req.body || {};
      const bookingId  = b.booking_id;
      const firstName  = String(b.first_name || '').trim();
      const lastName   = String(b.last_name  || '').trim() || null;
      const email      = String(b.email      || '').trim().toLowerCase();
      const phone      = String(b.phone      || '').trim() || null;

      if (!bookingId)  return res.status(400).json({ error: 'booking_id is required.' });
      if (!firstName)  return res.status(400).json({ error: 'First name is required.' });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
        return res.status(400).json({ error: 'Enter a valid email address.' });
      }
      if (isPlaceholderGuestEmail(email)) {
        return res.status(400).json({
          error: 'That address is the shared Airbnb inbox. It is not saved and will not be emailed.',
        });
      }

      // The booking must exist, and we need the primary guest's address
      // so the same person is not added twice under two hats.
      const { data: booking } = await supabase
        .from('bookings')
        .select('id, request_id, guest_id, guests ( email )')
        .eq('id', bookingId)
        .single();

      if (!booking) return res.status(404).json({ error: 'Booking not found.' });

      const primaryEmail = String(booking.guests?.email || '').toLowerCase();
      if (primaryEmail && primaryEmail === email) {
        return res.status(409).json({
          error: 'That is already the primary guest on this booking.'
        });
      }

      const linked = await resolveAdditionalPerson(supabase, {
        first_name: firstName, last_name: lastName, email, phone,
      });
      if (linked.guest && String(linked.guest.id) === String(booking.guest_id)) {
        return res.status(409).json({
          error: `That email is already ${linked.guest.customer_number || 'the primary guest'} on this booking.`,
        });
      }

      const partyRow = {
        booking_id: bookingId,
        first_name: firstName,
        last_name:  lastName,
        email,
        phone,
        added_by:   'admin',
      };
      if (linked.guest?.id) partyRow.guest_id = linked.guest.id;

      let { data, error } = await supabase
        .from('booking_guests')
        .insert(partyRow)
        .select('id, first_name, last_name, email, phone, receives_email, added_by, created_at')
        .single();

      if (error && (error.code === 'PGRST204' || /guest_id/i.test(error.message || ''))) {
        delete partyRow.guest_id;
        ({ data, error } = await supabase
          .from('booking_guests')
          .insert(partyRow)
          .select('id, first_name, last_name, email, phone, receives_email, added_by, created_at')
          .single());
      }

      if (notReady(error)) {
        return res.status(503).json({
          error: 'Additional guests are not set up yet. Run db/additional-guests.sql in Supabase.'
        });
      }
      // Unique index on (booking_id, lower(email)).
      if (error && error.code === '23505') {
        return res.status(409).json({ error: 'That person is already on this booking.' });
      }
      if (error) return res.status(500).json({ error: error.message });

      await logAudit(auth.admin, 'create', 'booking_guests', data.id,
        `Added ${firstName} ${lastName || ''} (${email}) to booking ${booking.request_id || bookingId}`.replace(/\s+/g, ' '));

      return res.status(201).json(data);
    }

    // ── Toggle whether they receive email ──
    if (req.method === 'PATCH') {
      const { id, receives_email } = req.body || {};
      if (!id) return res.status(400).json({ error: 'id is required.' });

      const { data, error } = await supabase
        .from('booking_guests')
        .update({ receives_email: !!receives_email, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select('id, first_name, last_name, email, receives_email')
        .single();

      if (error) return res.status(500).json({ error: error.message });

      await logAudit(auth.admin, 'update', 'booking_guests', id,
        `${receives_email ? 'Resumed' : 'Paused'} emails for ${data.email}`);

      return res.status(200).json(data);
    }

    // ── Remove ──
    if (req.method === 'DELETE') {
      const id = req.query.id || req.body?.id;
      if (!id) return res.status(400).json({ error: 'id is required.' });

      const { data: existing } = await supabase
        .from('booking_guests')
        .select('email')
        .eq('id', id)
        .single();

      const { error } = await supabase.from('booking_guests').delete().eq('id', id);
      if (error) return res.status(500).json({ error: error.message });

      await logAudit(auth.admin, 'delete', 'booking_guests', id,
        `Removed ${existing?.email || 'additional guest'} from a booking`);

      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed.' });

  } catch (err) {
    console.error('[admin/party]', err);
    return res.status(500).json({ error: 'Could not update the guest list.' });
  }
}

// ════════════════════════════════════
// PORTAL SIGN-INS
// Guest portal login attempts, newest first. The table is created by
// db/airbnb-and-portal-signins.sql. Until that runs, this returns an
// empty list and says so — it does not invent history.
// ════════════════════════════════════
async function handlePortalSignIns(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });

  // Commas and filter metacharacters would break the PostgREST `or` list.
  const raw = String(req.query.q || '').trim().slice(0, 80);
  const q = raw.replace(/[%_,()*]/g, '');

  try {
    let query = supabase
      .from('portal_sign_in_attempts')
      .select('id, created_at, success, failure_reason, customer_number, guest_name, attempted_last_name, reservation_number, ip_address, user_agent')
      .order('created_at', { ascending: false })
      .limit(300);

    if (q) {
      query = query.or(
        `guest_name.ilike.%${q}%,attempted_last_name.ilike.%${q}%,reservation_number.ilike.%${q}%,customer_number.ilike.%${q}%`
      );
    }

    let { data, error } = await query;
    if (error && /customer_number/i.test(error.message || '')) {
      let retry = supabase
        .from('portal_sign_in_attempts')
        .select('id, created_at, success, failure_reason, guest_name, attempted_last_name, reservation_number, ip_address, user_agent')
        .order('created_at', { ascending: false })
        .limit(300);
      if (q) {
        retry = retry.or(
          `guest_name.ilike.%${q}%,attempted_last_name.ilike.%${q}%,reservation_number.ilike.%${q}%`
        );
      }
      const second = await retry;
      data = second.data;
      error = second.error;
    }
    if (error) {
      const missing = error.code === '42P01' || error.code === 'PGRST205'
        || /portal_sign_in_attempts/i.test(error.message || '');
      if (missing) {
        return res.status(200).json({
          setup_required: true,
          attempts: [],
          message: 'Sign-in history starts after db/airbnb-and-portal-signins.sql is applied. Nothing older than that is recorded.',
        });
      }
      throw error;
    }

    return res.status(200).json({ attempts: data || [], setup_required: false });
  } catch (err) {
    console.error('[admin/portal-signins]', err.message);
    return res.status(500).json({ error: 'Could not load portal sign-ins.' });
  }
}

// ════════════════════════════════════
// STAY FEEDBACK
// Guest Checkout-tab ratings. One row per reservation.
// ════════════════════════════════════
async function handleStayFeedback(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });

  try {
    const { data, error } = await supabase
      .from('stay_feedback')
      .select(`
        id, created_at, updated_at, guest_id, booking_id,
        ease_rating, experience_rating, cleanliness_rating, comments,
        guests ( first_name, last_name, customer_number ),
        bookings ( confirmation_id, request_id, confirmation_number, check_in_date, check_out_date )
      `)
      .order('created_at', { ascending: false })
      .limit(300);

    if (stayFeedbackTableMissing(error)) {
      return res.status(200).json({
        setup_required: true,
        feedback: [],
        summary: summarizeStayFeedback([]),
        message: STAY_FEEDBACK_SETUP_MESSAGE,
      });
    }
    if (error) throw error;

    const feedback = (data || []).map((row) => {
      const guest = row.guests || {};
      const booking = row.bookings || {};
      const guestName = [guest.first_name, guest.last_name].filter(Boolean).join(' ') || 'Guest';
      return {
        id: row.id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        guest_name: guestName,
        customer_number: guest.customer_number || null,
        reservation_number: booking.confirmation_id || booking.confirmation_number || booking.request_id || null,
        check_in_date: booking.check_in_date || null,
        check_out_date: booking.check_out_date || null,
        ease_rating: row.ease_rating,
        experience_rating: row.experience_rating,
        cleanliness_rating: row.cleanliness_rating,
        average: averageScore(row),
        comments: row.comments || '',
      };
    });

    return res.status(200).json({
      feedback,
      summary: summarizeStayFeedback(data || []),
      setup_required: false,
    });
  } catch (err) {
    console.error('[admin/stay-feedback]', err.message);
    return res.status(500).json({ error: 'Could not load stay feedback.' });
  }
}

// ════════════════════════════════════
// POSSIBLE DUPLICATE GUESTS
// Same name, different or blank email. One tap keeps a customer
// number and moves the other person's stays onto it, or dismisses
// the pair so it does not come back.
// ════════════════════════════════════
async function handleDuplicateGuests(req, res, token) {
  const auth = await validateAdminToken(token, 'family_admin');
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  const notReady = (error) =>
    error && (error.code === '42P01' || error.code === 'PGRST205'
      || /guest_duplicate_reviews/i.test(error.message || ''));

  try {
    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('guest_duplicate_reviews')
        .select('id, created_at, guest_a_id, guest_b_id')
        .eq('status', 'open')
        .order('created_at', { ascending: true })
        .limit(100);
      if (notReady(error)) {
        return res.status(200).json({
          setup_required: true,
          pairs: [],
          message: 'Possible duplicates appear after db/airbnb-and-portal-signins.sql is applied.',
        });
      }
      if (error) throw error;

      const ids = [...new Set((data || []).flatMap(r => [r.guest_a_id, r.guest_b_id]))];
      let guests = [];
      let bookings = [];
      if (ids.length) {
        const gRes = await supabase
          .from('guests')
          .select('id, customer_number, first_name, last_name, email, phone')
          .in('id', ids);
        if (gRes.error) throw gRes.error;
        guests = gRes.data || [];
        const bRes = await supabase
          .from('bookings')
          .select('id, guest_id, confirmation_id, request_id, check_in_date, check_out_date, status')
          .in('guest_id', ids)
          .order('check_in_date', { ascending: false });
        if (bRes.error) throw bRes.error;
        bookings = bRes.data || [];
      }

      const byId = new Map(guests.map(g => [g.id, g]));
      const shape = (id) => {
        const g = byId.get(id);
        if (!g) return null;
        const stays = bookings.filter(b => b.guest_id === id).slice(0, 6).map(b => ({
          id: b.id,
          number: b.confirmation_id || b.request_id || '',
          check_in_date: b.check_in_date,
          check_out_date: b.check_out_date,
          status: b.status,
        }));
        return { ...g, bookings: stays };
      };

      const pairs = (data || []).map(row => {
        const a = shape(row.guest_a_id);
        const b = shape(row.guest_b_id);
        if (!a || !b) return null;
        const [left, right] = [a, b].sort((x, y) =>
          String(x.customer_number || '').localeCompare(String(y.customer_number || '')));
        return { id: row.id, created_at: row.created_at, left, right };
      }).filter(Boolean);

      return res.status(200).json({ pairs, setup_required: false });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

    const { id, action, keep_guest_id } = req.body || {};
    if (!id) return res.status(400).json({ error: 'id is required.' });

    const { data: review, error: loadErr } = await supabase
      .from('guest_duplicate_reviews')
      .select('id, guest_a_id, guest_b_id, status')
      .eq('id', id)
      .single();
    if (notReady(loadErr)) {
      return res.status(400).json({ error: 'Run db/airbnb-and-portal-signins.sql before reviewing duplicates.' });
    }
    if (loadErr || !review) return res.status(404).json({ error: 'That pair is no longer in the queue.' });
    if (review.status !== 'open') {
      return res.status(409).json({ error: 'That pair was already reviewed.' });
    }

    if (action === 'dismiss') {
      const { error } = await supabase.from('guest_duplicate_reviews').update({
        status: 'dismissed',
        resolved_at: new Date().toISOString(),
        resolved_by: auth.admin.email,
      }).eq('id', id);
      if (error) throw error;
      await logAudit(auth.admin, 'updated', 'guests', review.guest_a_id,
        `Not a duplicate: guests ${review.guest_a_id} and ${review.guest_b_id} stay separate.`);
      return res.status(200).json({ success: true });
    }

    if (action !== 'merge') return res.status(400).json({ error: 'Unknown action.' });
    const ids = [review.guest_a_id, review.guest_b_id];
    if (!ids.includes(keep_guest_id)) {
      return res.status(400).json({ error: 'Keep one of the two customer numbers shown.' });
    }
    const dropId = ids.find(g => g !== keep_guest_id);
    const merged = await mergeGuests(supabase, { keepId: keep_guest_id, dropId });
    if (merged.error) return res.status(400).json({ error: merged.error });

    await supabase.from('guest_duplicate_reviews').update({
      status: 'merged',
      resolved_at: new Date().toISOString(),
      resolved_by: auth.admin.email,
      kept_guest_id: keep_guest_id,
    }).eq('id', id);

    const keptNo = merged.kept.customer_number || keep_guest_id;
    const dropNo = merged.dropped.customer_number || dropId;
    const pinNote = merged.copiedPin
      ? ` Portal PIN copied from ${dropNo} because ${keptNo} had none.`
      : ` Portal login remains the PIN on ${keptNo}.`;
    await logAudit(auth.admin, 'updated', 'guests', keep_guest_id,
      `Merged ${dropNo} into ${keptNo}. ${keptNo} is the surviving customer number. Stays, chats, and portal sign-ins moved.${pinNote}`);

    return res.status(200).json({
      success: true,
      customer_number: keptNo,
      copied_pin: merged.copiedPin,
    });
  } catch (err) {
    console.error('[admin/duplicate-guests]', err.message);
    return res.status(500).json({ error: 'Could not update that duplicate pair.' });
  }
}
