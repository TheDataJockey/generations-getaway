/**
 * FILE: api/_lib/email.js
 * NOT A DIRECT ENDPOINT - imported by api/bookings.js and api/cron.js
 *
 * MOVED to api/_lib/ so Vercel does not count it as a Serverless
 * Function. Files under api/ that start with _ are excluded from
 * the function count; the Hobby plan allows only 12.
 * USED BY: All automated email sending
 * ============================================================
 * PURPOSE:
 *   Contains all 6 email templates and the email sending logic.
 *   Emails are sent via Resend using the domain
 *   generationsgetawayfl.com as the sender.
 *
 * THE 6 EMAIL TEMPLATES:
 *
 *   1. sendBookingConfirmation - Instant on inquiry submission
 *      To: guest | From: bookings@generationsgetawayfl.com
 *      Content: Booking dates, what happens next
 *
 *   2. sendKyleNotification - Instant on inquiry submission
 *      To: kyle@ | From: bookings@generationsgetawayfl.com
 *      Content: Guest info, dates, link to dashboard
 *
 *   3. sendWelcomeEmail - 3 days before check-in
 *      To: guest | From: welcome@generationsgetawayfl.com
 *      Content: Door PIN, guest portal link, property info
 *
 *   4. sendDayBeforeReminder - Day before check-in
 *      To: guest | From: welcome@generationsgetawayfl.com
 *      Content: Door PIN, directions, parking
 *
 *   5. sendCheckoutReminder - Morning of checkout
 *      To: guest | From: welcome@generationsgetawayfl.com
 *      Content: Checkout checklist
 *
 *   6. sendReviewRequest - 1 day after checkout
 *      To: guest | From: welcome@generationsgetawayfl.com
 *      Content: Google review link
 *
 * REQUIRES: RESEND_API_KEY environment variable in Vercel
 */

import { isDeliverableGuestEmail, isPlaceholderGuestEmail } from './airbnb.js';
import { lasOlasBridgeNoticeForStay, lasOlasBridgeNoticeHtml } from './stay-notices.js';

const RESEND_API_KEY  = process.env.RESEND_API_KEY;
const BASE_URL        = 'https://www.generationsgetawayfl.com';
const PROPERTY_NAME   = 'Generations Getaway LLC';
const PROPERTY_ADDRESS = '647 NE 16th Terrace, Fort Lauderdale, FL 33304';
const KYLE_EMAIL      = 'kyle@generationsgetawayfl.com';
const FROM_WELCOME    = `${PROPERTY_NAME} <welcome@generationsgetawayfl.com>`;
const FROM_BOOKINGS   = `${PROPERTY_NAME} <bookings@generationsgetawayfl.com>`;

// ── Shared email styles ──
export const emailStyles = `
  <style>
    body { margin:0; padding:0; background:#0D1B2E; font-family:'Helvetica Neue',Arial,sans-serif; }
    .wrapper { max-width:600px; margin:0 auto; background:#1B2A4A; }
    .header { background:#0D1B2E; padding:32px 40px; text-align:center; border-bottom:1px solid rgba(91,141,217,0.2); }
    .header img { width:72px; height:72px; }
    .header-title { font-family:Georgia,serif; font-size:22px; font-weight:300; color:#A8C4E0; margin:12px 0 4px; letter-spacing:0.05em; }
    .header-sub { font-size:11px; color:#7A90AE; letter-spacing:0.2em; text-transform:uppercase; }
    .body { padding:36px 40px; }
    .greeting { font-family:Georgia,serif; font-size:26px; font-weight:300; color:#F4F7FB; margin-bottom:16px; line-height:1.3; }
    .greeting em { font-style:italic; color:#A8C4E0; }
    p { font-size:15px; color:rgba(164,196,224,0.85); line-height:1.8; margin:0 0 16px; }
    /* The info card is a TABLE, not flexbox. Gmail strips display:flex, and
       the label and value then collapsed into each other on screen
       ("Check-InTomorrow, Saturday..."). Tables render everywhere. */
    .info-card { background:rgba(13,27,46,0.6); border:1px solid rgba(91,141,217,0.2); border-radius:6px; margin:24px 0; }
    table.info { width:100%; border-collapse:collapse; }
    table.info td { padding:12px 24px; font-size:14px; vertical-align:top; border-bottom:1px solid rgba(91,141,217,0.12); }
    table.info tr:last-child td { border-bottom:none; }
    td.label { color:#7A90AE; letter-spacing:0.08em; text-transform:uppercase; font-size:11px; white-space:nowrap; width:1%; padding-top:15px; }
    td.value { color:#F4F7FB; font-weight:500; text-align:right; line-height:1.6; }
    .pin-box { background:rgba(46,95,163,0.2); border:1px solid rgba(91,141,217,0.3); border-radius:6px; padding:20px; text-align:center; margin:24px 0; }
    .pin-label { font-size:11px; letter-spacing:0.25em; text-transform:uppercase; color:#7A90AE; margin-bottom:8px; }
    .pin-code { font-family:Georgia,serif; font-size:42px; font-weight:300; color:#A8C4E0; letter-spacing:0.3em; }
    .btn { display:inline-block; background:#2E5FA3; color:#ffffff !important; text-decoration:none; padding:14px 32px; border-radius:4px; font-size:13px; letter-spacing:0.15em; text-transform:uppercase; margin:8px 0; }
    .btn-outline { display:inline-block; border:1px solid rgba(91,141,217,0.4); color:#A8C4E0 !important; text-decoration:none; padding:12px 28px; border-radius:4px; font-size:13px; letter-spacing:0.12em; text-transform:uppercase; margin:8px 0; }
    /* Checklists are tables for the same reason. Gmail dropped
       list-style:none along with the flex, so bullets appeared beside
       the markers. */
    table.checklist { width:100%; border-collapse:collapse; margin:16px 0; }
    table.checklist td { padding:10px 0; border-bottom:1px solid rgba(91,141,217,0.1); font-size:14px; color:rgba(164,196,224,0.85); vertical-align:top; line-height:1.7; }
    table.checklist tr:last-child td { border-bottom:none; }
    td.check { color:#34c759; font-size:16px; width:26px; padding-right:6px; }
    .divider { border:none; border-top:1px solid rgba(91,141,217,0.15); margin:28px 0; }
    .footer { background:#0D1B2E; padding:24px 40px; text-align:center; border-top:1px solid rgba(91,141,217,0.15); }
    .footer p { font-size:12px; color:#7A90AE; margin:4px 0; }
    .footer a { color:#5B8DD9; text-decoration:none; }
    .star { color:#FFD54F; font-size:22px; }
    .highlight { color:#A8C4E0; font-weight:500; }
    @media (max-width:600px) {
      .body, .header, .footer { padding:24px 20px; }
      table.info td { padding:11px 18px; }
      td.label { width:auto; display:block; padding-bottom:2px; padding-top:12px; }
      td.value { display:block; text-align:left; padding-top:0; padding-bottom:12px; border-bottom:none; }
      .pin-code { font-size:32px; }
      .greeting { font-size:22px; }
    }
  </style>`;

// ── Send via Resend ──
/*
  The door code for THIS recipient.

  It lives on the guest now, not the booking: one person, one code on
  the keypad, whatever stay they are on. bookings.yale_pin_code is the
  old home and is still read as a fallback, so the deploy and the
  database migration can happen in either order without an email going
  out with no PIN in it.

  Additional guests on a booking have no door_pin of their own, so they
  are masked automatically; sendToParty passes the primary guest's code
  down to them only when the share setting allows it.
*/
function doorPin(guest, booking) {
  return guest?.door_pin || booking?.yale_pin_code || null;
}

// Format a number as USD for email display.
function money(n) {
  return '$' + Number(n || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
}

// ── Non-production email safety ──
// Ported from the dev branch (commit ada33c4, "Preview email safety").
// Previews run against the LIVE database and the live Resend key, so
// outside production (VERCEL_ENV = preview or development, or unset)
// every email is redirected to EMAIL_OVERRIDE_TO and the original
// recipient is noted in the subject. Fail safe: outside production, if
// EMAIL_OVERRIDE_TO is unset, or is set to anything other than Kyle's
// own address, nothing is sent. Production is unchanged.
const PREVIEW_ALLOWED_RECIPIENTS = Object.freeze([KYLE_EMAIL]);

export function applyEmailSafety({ to, subject }) {
  if (process.env.VERCEL_ENV === 'production') return { to, subject, redirected: false };
  const override = (process.env.EMAIL_OVERRIDE_TO || '').trim().toLowerCase();
  if (!override) return null;
  if (!PREVIEW_ALLOWED_RECIPIENTS.includes(override)) return null;
  const original = Array.isArray(to) ? to.join(', ') : String(to || '');
  return { to: override, subject: `[PREVIEW \u2192 was: ${original}] ${subject}`, redirected: true };
}

export async function sendEmail({ to, from, subject, html, text, reply_to, idempotencyKey }) {
  // The shared Airbnb inbox is not a guest. Never deliver there, even
  // if a caller forgot to check. Kyle's own address is not this one.
  if (isPlaceholderGuestEmail(to)) {
    console.warn('[email] Blocked a guest email to the shared Airbnb placeholder address');
    return {
      success: false,
      skipped: true,
      error: 'The shared Airbnb address is not a guest inbox, so nothing was sent.',
    };
  }
  if (isPlaceholderGuestEmail(reply_to)) reply_to = undefined;

  const safe = applyEmailSafety({ to, subject });
  if (!safe) {
    console.warn('[email] Non-production and EMAIL_OVERRIDE_TO is unset or not Kyle — email suppressed');
    return {
      success: false,
      skipped: true,
      suppressed: true,
      error: 'Preview deployments only send email to Kyle, so nothing was sent.',
    };
  }
  ({ to, subject } = safe);

  if (!RESEND_API_KEY) {
    console.error('[email] RESEND_API_KEY not set');
    return { success: false, error: 'API key not configured' };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${RESEND_API_KEY}`,
        // Same question from the same guest reuses this key for 24 hours,
        // so a retry does not email Kyle twice.
        ...(idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey).slice(0, 256) } : {}),
      },
      // Resend is send-only — it does not host a mailbox. Without an
      // explicit reply-to, a guest replying to bookings@ or welcome@ only
      // reaches you if those addresses exist with your email provider.
      // Several templates say "reply to this email", so default replies
      // to Kyle's real inbox unless a caller overrides it.
      body: JSON.stringify({
        from, to, subject, html, text,
        reply_to: reply_to || (to === KYLE_EMAIL ? undefined : KYLE_EMAIL),
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      console.error('[email] Resend error:', data);
      return { success: false, error: data.message };
    }
    console.log(`[email] Sent to ${to}: ${subject}`);
    return { success: true, id: data.id, redirected_to_kyle: !!safe.redirected };

  } catch (err) {
    console.error('[email] Send failed:', err.message);
    return { success: false, error: err.message };
  }
}

// ════════════════════════════════════════════════════════
// TEMPLATE 1 — Booking Confirmation (instant)
// ════════════════════════════════════════════════════════
export async function sendBookingConfirmation({ guest, booking }) {
  const subject = `We received your inquiry — ${PROPERTY_NAME}`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">${PROPERTY_NAME}</div>
    <div class="header-sub">Fort Lauderdale, Florida</div>
  </div>
  <div class="body">
    <div class="greeting">Thank you, <em>${guest.first_name}</em>.</div>
    <p>We've received your booking inquiry and will be in touch shortly to confirm your stay at ${PROPERTY_NAME}.</p>

    <div class="info-card">
      <table class="info">
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)}</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)}</td></tr>
        <tr><td class="label">Guests</td><td class="value">${booking.num_guests || 1}</td></tr>
        <tr><td class="label">Property</td><td class="value">${PROPERTY_ADDRESS}</td></tr>
      </table>
    </div>

    <p>Here's what happens next:</p>
    <table class="checklist">
      <tr><td class="check">✓</td><td>We'll review your dates and confirm availability</td></tr>
      <tr><td class="check">✓</td><td>You'll receive a confirmation email once approved</td></tr>
      <tr><td class="check">✓</td><td>A secure payment request follows for a 50% deposit</td></tr>
      <tr><td class="check">✓</td><td>The remaining balance is due 14 days before arrival</td></tr>
      <tr><td class="check">✓</td><td>3 days before check-in, we'll send your guest portal access with door PIN and WiFi details</td></tr>
    </table>

    <hr class="divider"/>
    <p style="font-size:13px;">Questions? Reply to this email or reach us at <a href="mailto:${KYLE_EMAIL}" style="color:#5B8DD9;">${KYLE_EMAIL}</a></p>
  </div>
  <div class="footer">
    <p>${PROPERTY_NAME} &nbsp;&middot;&nbsp; ${PROPERTY_ADDRESS}</p>
    <p><a href="${BASE_URL}">${BASE_URL}</a></p>
  </div>
${booking && booking.party_notice ? booking.party_notice : ''}</div></body></html>`;

  const text = `Thank you, ${guest.first_name}. We received your inquiry for ${formatDate(booking.check_in_date)} – ${formatDate(booking.check_out_date)}. We'll be in touch shortly to confirm your stay.`;

  return sendEmail({ to: guest.email, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 2 — Kyle Notification (instant)
// ════════════════════════════════════════════════════════
export async function sendKyleNotification({ guest, booking }) {
  const subject = `🏠 New Booking Inquiry — ${guest.first_name} ${guest.last_name}`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">New Booking Inquiry</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting"><em>New inquiry</em> received.</div>
    <div class="info-card">
      <table class="info">
        <tr><td class="label">Guest</td><td class="value">${guest.first_name} ${guest.last_name}</td></tr>
        <tr><td class="label">Email</td><td class="value">${guest.email}</td></tr>
        <tr><td class="label">Phone</td><td class="value">${guest.phone || '—'}</td></tr>
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)}</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)}</td></tr>
        <tr><td class="label">Guests</td><td class="value">${booking.num_guests || 1}</td></tr>
        <tr><td class="label">Source</td><td class="value" style="text-transform:capitalize;">${booking.booking_source || 'Direct'}</td></tr>

        ${booking.discount_code ? `<tr><td class="label">Discount Code</td><td class="value"><strong>${booking.discount_code}</strong></td></tr>` : ''}
        ${booking.quote ? `
        <tr><td class="label">Nights</td><td class="value">${booking.quote.nights}</td></tr>
        <tr><td class="label">Standard Rate</td><td class="value">${money(booking.quote.subtotal)}</td></tr>
        ${booking.quote.discount > 0 ? `<tr><td class="label">Discount</td><td class="value">-${money(booking.quote.discount)}${booking.quote.discount_label ? ` (${booking.quote.discount_label})` : ''}</td></tr>` : ''}
        <tr><td class="label">Tax</td><td class="value">${money(booking.quote.tax)}</td></tr>
        <tr><td class="label">Estimated Total</td><td class="value"><strong>${booking.quote.total === 0 ? 'COMPLIMENTARY' : money(booking.quote.total)}</strong></td></tr>
        ${booking.quote.below_minimum ? `<tr><td class="label">Note</td><td class="value">Below the ${booking.quote.min_nights}-night minimum &mdash; needs your approval</td></tr>` : ''}
        ` : ''}
        ${booking.special_requests ? `<tr><td class="label">Notes</td><td class="value" style="max-width:320px;">${booking.special_requests}</td></tr>` : ''}
      </table>
    </div>
    <div style="text-align:center;margin-top:24px;">
      <a href="${BASE_URL}/admin/dashboard.html" class="btn">Review in Dashboard</a>
    </div>
  </div>
  <div class="footer"><p>${PROPERTY_NAME} Admin Notification</p></div>
</div></body></html>`;

  const text = `New booking inquiry from ${guest.first_name} ${guest.last_name} (${guest.email}). `
    + `Check-in: ${formatDate(booking.check_in_date)}, Check-out: ${formatDate(booking.check_out_date)}.`
    + (booking.discount_code ? ` Code used: ${booking.discount_code}.` : '')
    + (booking.quote ? ` Estimated total: ${booking.quote.total === 0 ? 'COMPLIMENTARY' : money(booking.quote.total)}.` : '');

  return sendEmail({ to: KYLE_EMAIL, from: FROM_BOOKINGS, subject, html, text });
}

function escapeEmail(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

// ════════════════════════════════════════════════════════
// Ask Us — unanswered guest question (to Kyle only)
// ════════════════════════════════════════════════════════
// First name and a booking reference only. No last name,
// email, phone, or payment details. Previews still go through
// applyEmailSafety, which sends only to Kyle or sends nothing.
export async function sendUnansweredQuestion({ firstName, bookingLabel, question, idempotencyKey }) {
  const plainName = String(firstName || 'a guest').replace(/[\r\n]+/g, ' ').trim().slice(0, 60) || 'a guest';
  const who = escapeEmail(plainName);
  const subject = `Ask Us: unanswered question from ${plainName}`;
  const bookingRow = bookingLabel
    ? `<tr><td class="label">Booking</td><td class="value">${escapeEmail(bookingLabel)}</td></tr>`
    : '';

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Unanswered Guest Question</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <p>A guest asked something the house guide does not answer. This note went only to you.</p>
    <div class="info-card">
      <table class="info">
        <tr><td class="label">Guest</td><td class="value">${who}</td></tr>
        ${bookingRow}
        <tr><td class="label">Question</td><td class="value">${escapeEmail(question)}</td></tr>
      </table>
    </div>
    <div style="text-align:center;margin-top:24px;">
      <a href="${BASE_URL}/admin/dashboard.html" class="btn">Open the knowledge page</a>
    </div>
  </div>
  <div class="footer"><p>${PROPERTY_NAME} Admin Notification</p></div>
</div></body></html>`;

  const text = `Unanswered question from ${who}.`
    + (bookingLabel ? ` Booking: ${bookingLabel}.` : '')
    + ` Question: ${question}`;

  return sendEmail({
    to: KYLE_EMAIL,
    from: FROM_BOOKINGS,
    subject,
    html,
    text,
    idempotencyKey,
  });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 3 — Welcome Email (3 days before check-in)
// ════════════════════════════════════════════════════════
export function buildWelcomeEmail({ guest, booking }) {
  const subject = `Your stay is almost here — ${PROPERTY_NAME}`;
  const portalUrl = `${BASE_URL}/welcome.html`;
  const bridgeNotice = lasOlasBridgeNoticeForStay(booking);
  const bridgeNoticeHtml = lasOlasBridgeNoticeHtml(booking);

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">${PROPERTY_NAME}</div>
    <div class="header-sub">Fort Lauderdale, Florida</div>
  </div>
  <div class="body">
    <div class="greeting">We can't wait to welcome you, <em>${guest.first_name}</em>.</div>
    <p>Your stay at ${PROPERTY_NAME} begins in just 3 days. Everything is being prepared for your arrival — here's everything you need to know.</p>

    <div class="info-card">
      <table class="info">
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)} after 4:00 PM</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)} by 11:00 AM</td></tr>
        <tr><td class="label">Address</td><td class="value">${PROPERTY_ADDRESS}</td></tr>
        <tr><td class="label">Parking</td><td class="value">Driveway only — no street parking</td></tr>
      </table>
    </div>

    ${doorPin(guest, booking) ? `
    <div class="pin-box">
      <div class="pin-label">Your Door PIN Code</div>
      <div class="pin-code">${doorPin(guest, booking)}</div>
      <p style="font-size:13px;color:#7A90AE;margin:8px 0 0;">Enter this code on the Yale keypad at the front door</p>
    </div>` : booking.pin_withheld_to ? `
    <div class="pin-box">
      <div class="pin-label">Door PIN Code</div>
      <p style="font-size:14px;color:#A8C4E0;margin:6px 0 0;line-height:1.7;">
        The entry code for this stay was sent to
        <strong>${booking.pin_withheld_to}</strong>, who booked the house.
        Ask them for it before you arrive.
      </p>
    </div>` : ''}

    ${booking.welcome_note ? `
    <hr class="divider"/>
    <p style="font-family:Georgia,serif;font-size:16px;font-style:italic;color:#A8C4E0;line-height:1.8;">"${booking.welcome_note}"</p>
    <hr class="divider"/>` : ''}

    ${bridgeNoticeHtml}

    <p>Your <span class="highlight">Guest Portal</span> has everything you need — WiFi password, pool instructions, house rules, local recommendations, and a direct chat with us:</p>

    <div style="text-align:center;margin:24px 0;">
      <a href="${portalUrl}" class="btn">Access Your Guest Portal</a>
    </div>

    <p style="font-size:13px;color:#7A90AE;text-align:center;">Log in with your last name and the 4-digit PIN above</p>

    <hr class="divider"/>

    <p><span class="highlight">WiFi:</span> Details available in your Guest Portal after check-in.</p>
    <p><span class="highlight">Pool & Spa:</span> Heated year-round. The pool and spa are controlled in the iAquaLink app. Step-by-step instructions are in the Pool &amp; Spa tab of the guest portal.</p>
    <p><span class="highlight">Questions?</span> Reply to this email or use the chat in your Guest Portal — we're always here.</p>
  </div>
  <div class="footer">
    <p>${PROPERTY_NAME} &nbsp;&middot;&nbsp; ${PROPERTY_ADDRESS}</p>
    <p><a href="${BASE_URL}">${BASE_URL}</a></p>
  </div>
${booking && booking.party_notice ? booking.party_notice : ''}</div></body></html>`;

  const text = `Your stay at ${PROPERTY_NAME} begins in 3 days on ${formatDate(booking.check_in_date)}. Your door PIN is ${doorPin(guest, booking) || 'provided at check-in'}. Access your guest portal at ${portalUrl}. Pool & Spa: Heated year-round. The pool and spa are controlled in the iAquaLink app. Step-by-step instructions are in the Pool & Spa tab of the guest portal.`
    + (bridgeNotice ? ` ${bridgeNotice}` : '');

  return { subject, html, text };
}

export async function sendWelcomeEmail({ guest, booking }) {
  const { subject, html, text } = buildWelcomeEmail({ guest, booking });
  return sendEmail({ to: guest.email, from: FROM_WELCOME, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 4 — Day Before Reminder
// ════════════════════════════════════════════════════════
export function buildDayBeforeReminder({ guest, booking }) {
  const subject = `See you tomorrow! — ${PROPERTY_NAME}`;
  const bridgeNotice = lasOlasBridgeNoticeForStay(booking);
  const bridgeNoticeHtml = lasOlasBridgeNoticeHtml(booking);

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">${PROPERTY_NAME}</div>
    <div class="header-sub">Fort Lauderdale, Florida</div>
  </div>
  <div class="body">
    <div class="greeting">See you <em>tomorrow</em>, ${guest.first_name}!</div>
    <p>Everything you need for an easy arrival is below. Check-in opens at
       4:00 PM &mdash; come any time after that, no need to tell us when.</p>

    <div class="info-card">
      <table class="info">
        <tr><td class="label">Check-In</td><td class="value">Tomorrow, ${formatDate(booking.check_in_date)}<br/>after 4:00 PM</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)}<br/>by 11:00 AM</td></tr>
        <tr><td class="label">Address</td><td class="value">${PROPERTY_ADDRESS}</td></tr>
        <tr><td class="label">Parking</td><td class="value">Driveway only &mdash; no street parking</td></tr>
      </table>
    </div>

    ${doorPin(guest, booking) ? `
    <div class="pin-box">
      <div class="pin-label">Door PIN Code</div>
      <div class="pin-code">${doorPin(guest, booking)}</div>
      <p style="font-size:13px;color:#7A90AE;margin:8px 0 0;">Yale keypad at the front door — no key needed</p>
    </div>` : booking.pin_withheld_to ? `
    <div class="pin-box">
      <div class="pin-label">Door PIN Code</div>
      <p style="font-size:14px;color:#A8C4E0;margin:6px 0 0;line-height:1.7;">
        <strong>${booking.pin_withheld_to}</strong> has the entry code for this
        stay — check with them before you set off.
      </p>
    </div>` : ''}

    <p><span class="highlight">Getting here</span></p>
    <table class="checklist">
      <tr><td class="check" style="color:#5B8DD9;">&rarr;</td><td><strong style="color:#F4F7FB;">From I-95</strong> &mdash; exit 31B for Sunrise Blvd East, then north on NE 6th Ave</td></tr>
      <tr><td class="check" style="color:#5B8DD9;">&rarr;</td><td><strong style="color:#F4F7FB;">From Fort Lauderdale Airport</strong> &mdash; about 20 minutes north on US-1</td></tr>
      <tr><td class="check" style="color:#5B8DD9;">&rarr;</td><td><strong style="color:#F4F7FB;">Rideshare</strong> &mdash; Uber and Lyft both serve the area reliably</td></tr>
    </table>

    ${bridgeNoticeHtml}

    <div style="text-align:center;margin:24px 0;">
      <a href="https://maps.google.com/?q=647+NE+16th+Terrace+Fort+Lauderdale+FL+33304" class="btn-outline">Get Directions</a>
      &nbsp;&nbsp;
      <a href="${BASE_URL}/welcome.html" class="btn">Guest Portal</a>
    </div>

    <hr class="divider"/>
    <p style="font-size:13px;">Anything you need before you set off? Just reply to
       this email &mdash; we usually answer within the hour.</p>
  </div>
  <div class="footer">
    <p>${PROPERTY_NAME} &nbsp;&middot;&nbsp; ${PROPERTY_ADDRESS}</p>
    <p><a href="${BASE_URL}">${BASE_URL}</a></p>
  </div>
${booking && booking.party_notice ? booking.party_notice : ''}</div></body></html>`;

  const text = `See you tomorrow, ${guest.first_name}! Check-in is after 4:00 PM at ${PROPERTY_ADDRESS}, and check-out is ${formatDate(booking.check_out_date)} by 11:00 AM. Your door PIN is ${doorPin(guest, booking) || 'in your guest portal'}. Directions: https://maps.google.com/?q=647+NE+16th+Terrace+Fort+Lauderdale+FL`
    + (bridgeNotice ? ` ${bridgeNotice}` : '');

  return { subject, html, text };
}

export async function sendDayBeforeReminder({ guest, booking }) {
  const { subject, html, text } = buildDayBeforeReminder({ guest, booking });
  return sendEmail({ to: guest.email, from: FROM_WELCOME, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 5 — Checkout Reminder (morning of checkout)
// ════════════════════════════════════════════════════════
export async function sendCheckoutReminder({ guest, booking }) {
  const subject = `Checkout today by 11 AM — ${PROPERTY_NAME}`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">${PROPERTY_NAME}</div>
    <div class="header-sub">Fort Lauderdale, Florida</div>
  </div>
  <div class="body">
    <div class="greeting">Good morning, <em>${guest.first_name}</em>.</div>
    <p>We hope you had a wonderful stay! Today is checkout day — please be out by <span class="highlight">11:00 AM</span>.</p>

    <p>Before you go, please take care of the following:</p>

    <table class="checklist">
      <tr><td class="check">☐</td><td>Leave used bath towels and pool towels in the bathtub</td></tr>
      <tr><td class="check">☐</td><td>Place any used dishes in the sink or dishwasher</td></tr>
      <tr><td class="check">☐</td><td>Empty the refrigerator of any food you brought</td></tr>
      <tr><td class="check">☐</td><td>Turn off all lights, fans, and AC</td></tr>
      <tr><td class="check">☐</td><td>Close all windows</td></tr>
      <tr><td class="check">☐</td><td>Lock all doors and windows</td></tr>
      <tr><td class="check">☐</td><td>Leave the keys/fobs on the kitchen counter (if applicable)</td></tr>
      <tr><td class="check">☐</td><td>Make sure the pool gate is latched</td></tr>
    </table>

    <div class="info-card">
      <table class="info">
        <tr><td class="label">Checkout Time</td><td class="value">By 11:00 AM today</td></tr>
        <tr><td class="label">Late Checkout</td><td class="value">Contact us if you need extra time</td></tr>
      </table>
    </div>

    <p>It's been a pleasure having you. Safe travels, ${guest.first_name}!</p>

    <div style="text-align:center;margin:24px 0;">
      <a href="${BASE_URL}/welcome.html" class="btn-outline">Full Checkout Checklist</a>
    </div>
  </div>
  <div class="footer">
    <p>${PROPERTY_NAME} &nbsp;&middot;&nbsp; ${PROPERTY_ADDRESS}</p>
    <p><a href="${BASE_URL}">${BASE_URL}</a></p>
  </div>
${booking && booking.party_notice ? booking.party_notice : ''}</div></body></html>`;

  const text = `Good morning ${guest.first_name}! Checkout is today by 11 AM. Please leave used towels in the bathtub, place used dishes in the sink or dishwasher, close all windows, and lock up. Safe travels!`;

  return sendEmail({ to: guest.email, from: FROM_WELCOME, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 6 — Review Request (1 day after checkout)
// ════════════════════════════════════════════════════════
export async function sendReviewRequest({ guest, booking }) {
  const subject = `How was your stay? — ${PROPERTY_NAME}`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">${PROPERTY_NAME}</div>
    <div class="header-sub">Fort Lauderdale, Florida</div>
  </div>
  <div class="body">
    <div class="greeting">We hope you had an <em>amazing</em> stay.</div>
    <p>Thank you for choosing ${PROPERTY_NAME}, ${guest.first_name}. We truly hope your time in Fort Lauderdale was everything you hoped for.</p>

    <p>If you enjoyed your stay, we'd be incredibly grateful if you could take a moment to leave us a review. It means the world to us and helps future guests discover our home.</p>

    <div style="text-align:center;margin:32px 0;">
      <div class="star">★★★★★</div>
      <p style="font-size:13px;color:#7A90AE;margin:8px 0 20px;">It only takes 2 minutes</p>
      <a href="https://www.google.com/maps/search/?api=1&query=Generations+Getaway+LLC+Fort+Lauderdale" class="btn">Leave a Google Review</a>
    </div>

    <hr class="divider"/>

    <p>We'd also love to hear any private feedback — what we did well, and what we could do better. Simply reply to this email and we'll read every word.</p>

    <p>We hope to welcome you back to Fort Lauderdale soon!</p>

    <p style="font-family:Georgia,serif;font-style:italic;color:#A8C4E0;">With warmth,<br/>The Generations Getaway Team</p>
  </div>
  <div class="footer">
    <p>${PROPERTY_NAME} &nbsp;&middot;&nbsp; ${PROPERTY_ADDRESS}</p>
    <p><a href="${BASE_URL}">${BASE_URL}</a> &nbsp;&middot;&nbsp; <a href="mailto:${KYLE_EMAIL}">Contact Us</a></p>
  </div>
${booking && booking.party_notice ? booking.party_notice : ''}</div></body></html>`;

  const text = `Thank you for staying at ${PROPERTY_NAME}, ${guest.first_name}! We'd love it if you could leave us a Google review. Your feedback helps future guests discover our home.`;

  return sendEmail({ to: guest.email, from: FROM_WELCOME, subject, html, text });
}

// ════════════════════════════════════════════════════════
// HELPER: Format date as "Monday, April 25, 2026"
// ════════════════════════════════════════════════════════
function formatDate(dateStr) {
  if (!dateStr) return '—';
  try {
    return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
    });
  } catch { return dateStr; }
}

// ════════════════════════════════════════════════════════
// TEMPLATE 7 — Booking Approved (sent when Kyle confirms)
// ════════════════════════════════════════════════════════
export async function sendBookingApproved({ guest, booking }) {
  const subject = `Your stay is confirmed \u2014 ${PROPERTY_NAME}`;

  const deposit = booking.deposit_amount != null ? money(booking.deposit_amount) : null;
  const balance = booking.balance_amount ? money(booking.balance_amount) : null;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Your Stay Is Confirmed</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting">Great news, <em>${guest.first_name}</em>.</div>
    <p>We've confirmed your dates. Here are the details:</p>
    <div class="info-card">
      <table class="info">
        ${booking.request_id ? `<tr><td class="label">Request</td><td class="value">${booking.request_id}</td></tr>` : ''}
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)} after 4:00 PM</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)} by 11:00 AM</td></tr>
        <tr><td class="label">Guests</td><td class="value">${booking.num_guests || 1}</td></tr>
        ${booking.quoted_total != null ? `<tr><td class="label">Total</td><td class="value">${booking.payment_status === 'external' ? 'Paid through Airbnb' : Number(booking.quoted_total) === 0 ? 'Complimentary' : money(booking.quoted_total)}</td></tr>` : ''}
        ${booking.payment_status === 'external' ? '' : deposit ? `<tr><td class="label">Deposit Due Now</td><td class="value">${deposit}</td></tr>` : ''}
        ${booking.payment_status === 'external' ? '' : balance ? `<tr><td class="label">Balance</td><td class="value">${balance}${booking.balance_due_date ? ` due ${formatDate(booking.balance_due_date)}` : ''}</td></tr>` : ''}
      </table>
    </div>
    ${booking.payment_status === 'external' ? `
    <p>Payment for this stay was collected by Airbnb. Nothing further is due to us.
       We'll send your door code and arrival details a few days before you arrive.</p>` : Number(booking.quoted_total) === 0 ? `
    <p>No payment is required for this stay. We'll send your door code and
       arrival details a few days before you arrive.</p>` : `
    <p><strong>Next step:</strong> we will send a secure payment request for the
       deposit shortly. Your dates are held for you, and we'll follow up with your
       door code and arrival details a few days before check-in.</p>`}
    <p>Address: ${PROPERTY_ADDRESS}</p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
${booking && booking.party_notice ? booking.party_notice : ''}</div></body></html>`;

  const text = `Your stay at ${PROPERTY_NAME} is confirmed. `
    + `Check-in ${formatDate(booking.check_in_date)} after 4 PM, `
    + `check-out ${formatDate(booking.check_out_date)} by 11 AM.`
    + (deposit ? ` Deposit due: ${deposit}. A secure payment request follows.` : '');

  return sendEmail({ to: guest.email, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 8 — Booking Declined
// ════════════════════════════════════════════════════════
export async function sendBookingDeclined({ guest, booking }) {
  const subject = `Regarding your booking request \u2014 ${PROPERTY_NAME}`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Booking Request Update</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting">Hello <em>${guest.first_name}</em>,</div>
    <p>Thank you for your interest in ${PROPERTY_NAME}. Unfortunately we are
       not able to accommodate your requested dates
       ${booking.check_in_date ? `(${formatDate(booking.check_in_date)} to ${formatDate(booking.check_out_date)})` : ''}.</p>
    <p>We'd be glad to help you find alternative dates \u2014 just reply to this
       email and let us know what might work.</p>
    <p>No payment has been taken.</p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
</div></body></html>`;

  const text = `Thank you for your interest in ${PROPERTY_NAME}. `
    + `Unfortunately we cannot accommodate your requested dates. `
    + `Reply to this email and we'll help find alternatives. No payment has been taken.`;

  return sendEmail({ to: guest.email, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 9 — Payment Request (deposit or balance)
// ════════════════════════════════════════════════════════
export async function sendPaymentRequest({ guest, booking, payment_type, amount, payment_url }) {
  const isDeposit = payment_type === 'deposit';
  const isBalance = payment_type === 'balance';

  const label = isDeposit ? 'Deposit' : isBalance ? 'Balance' : 'Payment';
  const subject = `${label} request for your stay \u2014 ${PROPERTY_NAME}`;

  const intro = isDeposit
    ? `Your dates are confirmed. To secure them, please pay the 50% deposit below.`
    : isBalance
      ? `Your stay is coming up. Here is the remaining balance.`
      : `Here is the payment request for your stay.`;

  const timing = isBalance && booking.balance_due_date
    ? `<p>This balance is due by <strong>${formatDate(booking.balance_due_date)}</strong>.</p>`
    : isDeposit
      ? `<p>Once the deposit clears we'll send your arrival details. The remaining
         balance${booking.balance_due_date ? ` is due ${formatDate(booking.balance_due_date)}` : ' follows later'}.</p>`
      : '';

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">${label} Request</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting">Hello <em>${guest.first_name}</em>,</div>
    <p>${intro}</p>
    <div class="info-card">
      <table class="info">
        ${booking.request_id ? `<tr><td class="label">Request</td><td class="value">${booking.request_id}</td></tr>` : ''}
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)}</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)}</td></tr>
        <tr><td class="label">${label} Due</td><td class="value"><strong>${money(amount)}</strong></td></tr>
      </table>
    </div>
    <div style="text-align:center;margin:26px 0;">
      <a href="${payment_url}" class="btn">Pay ${money(amount)} Securely</a>
    </div>
    ${timing}
    <p style="font-size:13px;color:#7A90AE;">
      Payment is processed by Stripe. We never see or store your card details.
      If the button doesn't work, copy this link into your browser:<br/>
      <span style="word-break:break-all;">${payment_url}</span>
    </p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
</div></body></html>`;

  const text = `${label} request for your stay at ${PROPERTY_NAME}. `
    + `${formatDate(booking.check_in_date)} to ${formatDate(booking.check_out_date)}. `
    + `Amount due: ${money(amount)}. Pay securely here: ${payment_url}`;

  return sendEmail({ to: guest.email, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 10 — Set Up Your Guest Account (after deposit)
// ════════════════════════════════════════════════════════
export async function sendAccountSetup({ guest, booking, activation_url }) {
  const reference = booking.confirmation_id || booking.request_id || '';
  const subject   = `Set up your guest account \u2014 ${PROPERTY_NAME}`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Set Up Your Account</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting">Thank you, <em>${guest.first_name}</em>.</div>
    <p>We've received your deposit and your stay is secured. The last step is
       to set up your guest account, which gives you your arrival details and
       your door code.</p>

    <div class="info-card">
      <table class="info">
        <tr><td class="label">Reference</td><td class="value"><strong>${reference}</strong></td></tr>
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)} after 4:00 PM</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)} by 11:00 AM</td></tr>
      </table>
    </div>

    <p>You'll be asked for your <strong>last name</strong> and the
       <strong>reference above</strong>, then you'll choose a 4-digit PIN.</p>

    <div style="text-align:center;margin:24px 0;">
      <a href="${activation_url}" class="btn">Set Up My Account</a>
    </div>

    <div style="background:rgba(46,95,163,0.10);border-left:3px solid #5B8DD9;
                padding:14px 16px;margin:20px 0;border-radius:3px;">
      <p style="margin:0;font-size:13px;line-height:1.7;color:#A8C4E0;">
        <strong style="color:#F4F7FB;">Important:</strong> the 4-digit PIN you
        choose is what <strong>unlocks the front door</strong> when you arrive,
        and it's also how you sign in to your guest portal. Please choose
        something you'll remember, keep it private, and don't share it outside
        your party. For your security, common PINs such as 0000, 1111, 1234
        and 4321 can't be used.
      </p>
    </div>

    <p style="font-size:13px;color:#7A90AE;">
      This link is single use and expires in 30 days. If the button doesn't
      work, copy this into your browser:<br/>
      <span style="word-break:break-all;">${activation_url}</span>
    </p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
</div></body></html>`;

  const text = `Thank you ${guest.first_name} — your deposit is received. `
    + `Set up your guest account here: ${activation_url} `
    + `You'll need your last name and reference ${reference}. `
    + `The 4-digit PIN you choose unlocks the front door and signs you in to your portal.`;

  return sendEmail({ to: guest.email, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 11 — Returning Guest (already has an account)
// ════════════════════════════════════════════════════════
export async function sendReturningGuestConfirmation({ guest, booking }) {
  const reference = booking.confirmation_id || '';
  const subject   = `You're all set \u2014 ${PROPERTY_NAME}`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Welcome Back</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting">Good to have you back, <em>${guest.first_name}</em>.</div>
    <p>We've received your deposit and your stay is secured.</p>

    <div class="info-card">
      <table class="info">
        <tr><td class="label">Confirmation</td><td class="value"><strong>${reference}</strong></td></tr>
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)} after 4:00 PM</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)} by 11:00 AM</td></tr>
      </table>
    </div>

    <p><strong>You already have an account with us</strong>, so there's nothing
       to set up. Sign in to your guest portal with your last name and the same
       4-digit PIN you used last time &mdash; that PIN will unlock the front
       door for this stay too.</p>

    <div style="text-align:center;margin:24px 0;">
      <a href="${BASE_URL}/welcome.html" class="btn">Open My Guest Portal</a>
    </div>

    <p style="font-size:13px;color:#7A90AE;">
      Forgotten your PIN? Reply to this email and we'll sort it out before you arrive.
    </p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
</div></body></html>`;

  const text = `Welcome back ${guest.first_name}. Your deposit is received and `
    + `confirmation ${reference} is secured. You already have an account — sign in `
    + `with your last name and existing PIN, which also unlocks the front door. `
    + `Forgotten it? Reply to this email.`;

  return sendEmail({ to: guest.email, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 12 — PIN chosen (to Kyle, for the door lock)
// ════════════════════════════════════════════════════════
// The Yale lock has no API, so the code has to be programmed by hand.
// This email is what tells Kyle which code to enter.
export async function sendPinNotification({ guest, booking, pin }) {
  const reference = booking?.confirmation_id || booking?.request_id || '';
  const subject   = `ACTION: set door code ${pin} for ${guest.first_name} ${guest.last_name || ''}`.trim();

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Door Code To Program</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <p>${guest.first_name} ${guest.last_name || ''} has set their PIN. Program this
       into the Yale lock before their arrival.</p>
    <div class="info-card">
      <table class="info">
        <tr><td class="label">Door Code</td><td class="value" style="font-size:22px;letter-spacing:4px;"><strong>${pin}</strong></td></tr>
        <tr><td class="label">Guest</td><td class="value">${guest.first_name} ${guest.last_name || ''}</td></tr>
        ${reference ? `<tr><td class="label">Reference</td><td class="value">${reference}</td></tr>` : ''}
        ${booking?.check_in_date ? `<tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)}</td></tr>` : ''}
        ${booking?.check_out_date ? `<tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)}</td></tr>` : ''}
      </table>
    </div>
    <p style="font-size:13px;color:#7A90AE;">
      Remember to remove the code after checkout.
    </p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
</div></body></html>`;

  const text = `Program door code ${pin} for ${guest.first_name} ${guest.last_name || ''}`
    + `${reference ? ` (${reference})` : ''}`
    + `${booking?.check_in_date ? `, check-in ${formatDate(booking.check_in_date)}` : ''}. `
    + `Remove it after checkout.`;

  return sendEmail({ to: KYLE_EMAIL, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 13 — Remove door code (to Kyle, after checkout)
// ════════════════════════════════════════════════════════
export async function sendDoorCodeRemoval({ guest, booking, code }) {
  const reference = booking?.confirmation_id || booking?.request_id || '';
  const subject   = `ACTION: remove door code ${code} — ${guest.first_name} ${guest.last_name || ''}`.trim();

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Remove Door Code</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <p>${guest.first_name} ${guest.last_name || ''} checked out yesterday.
       Remove their code from the Yale lock.</p>
    <div class="info-card">
      <table class="info">
        <tr><td class="label">Code To Remove</td><td class="value" style="font-size:22px;letter-spacing:4px;"><strong>${code}</strong></td></tr>
        <tr><td class="label">Guest</td><td class="value">${guest.first_name} ${guest.last_name || ''}</td></tr>
        ${reference ? `<tr><td class="label">Reference</td><td class="value">${reference}</td></tr>` : ''}
        <tr><td class="label">Checked Out</td><td class="value">${formatDate(booking.check_out_date)}</td></tr>
      </table>
    </div>
    <p style="font-size:13px;color:#7A90AE;">
      Old codes left on the lock stay valid until removed.
    </p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
</div></body></html>`;

  const text = `Remove door code ${code} for ${guest.first_name} ${guest.last_name || ''}`
    + `${reference ? ` (${reference})` : ''}. They checked out ${formatDate(booking.check_out_date)}.`;

  return sendEmail({ to: KYLE_EMAIL, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 14 — PIN reset link (to guest)
// ════════════════════════════════════════════════════════
export async function sendPinReset({ guest, booking, activation_url }) {
  const reference = booking?.confirmation_id || '';
  const subject   = `Reset your PIN — ${PROPERTY_NAME}`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Reset Your PIN</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting">Hi <em>${guest.first_name}</em>,</div>
    <p>Use the link below to choose a new 4-digit PIN. Your previous PIN
       stops working as soon as you set the new one.</p>
    ${reference ? `<div class="info-card">
      <table class="info">
        <tr><td class="label">Confirmation</td><td class="value"><strong>${reference}</strong></td></tr>
      </table>
    </div>` : ''}
    <div style="text-align:center;margin:24px 0;">
      <a href="${activation_url}" class="btn">Choose a New PIN</a>
    </div>
    <div style="background:rgba(46,95,163,0.10);border-left:3px solid #5B8DD9;
                padding:14px 16px;margin:20px 0;border-radius:3px;">
      <p style="margin:0;font-size:13px;line-height:1.7;color:#A8C4E0;">
        <strong style="color:#F4F7FB;">Remember:</strong> this PIN unlocks the
        front door as well as your guest portal. Keep it private.
      </p>
    </div>
    <p style="font-size:13px;color:#7A90AE;">
      This link is single use and expires in 7 days. If you did not ask for
      this, you can ignore it &mdash; your current PIN still works.
    </p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
</div></body></html>`;

  const text = `Reset your PIN for ${PROPERTY_NAME}: ${activation_url} `
    + `This link expires in 7 days. The PIN unlocks the front door and your guest portal.`;

  return sendEmail({ to: guest.email, from: FROM_BOOKINGS, subject, html, text });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 15 — Cancellation request (to Kyle)
// ════════════════════════════════════════════════════════
// Guests cannot cancel themselves, so a request has to reach a person.
export async function sendCancellationRequest({ guest, booking, reason, refund }) {
  const reference = booking?.confirmation_id || booking?.request_id || '';
  const subject   = `CANCELLATION REQUEST — ${reference || 'booking'} — ${guest.first_name} ${guest.last_name || ''}`.trim();

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Cancellation Request</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <p><strong>${guest.first_name} ${guest.last_name || ''}</strong> has asked to
       cancel their reservation. Nothing has been changed &mdash; review and
       action it in the dashboard.</p>
    <div class="info-card">
      <table class="info">
        ${reference ? `<tr><td class="label">Reference</td><td class="value"><strong>${reference}</strong></td></tr>` : ''}
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)}</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)}</td></tr>
        <tr><td class="label">Guest Email</td><td class="value">${guest.email}</td></tr>
        ${guest.phone ? `<tr><td class="label">Phone</td><td class="value">${guest.phone}</td></tr>` : ''}
        ${booking.amount_received != null ? `<tr><td class="label">Paid To Date</td><td class="value">${money(booking.amount_received)}</td></tr>` : ''}
        ${refund ? `<tr><td class="label">Policy Refund</td><td class="value"><strong>${refund.pct}%</strong> — ${refund.label} (${refund.days} days out)</td></tr>` : ''}
      </table>
    </div>
    ${reason ? `<p><strong>Their reason:</strong><br/>${reason}</p>` : ''}
    <p style="font-size:13px;color:#7A90AE;">
      Refund percentages follow the published policy: 30+ days 100%,
      14&ndash;29 days 50%, 7&ndash;13 days 25%, under 7 days none.
    </p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
</div></body></html>`;

  const text = `Cancellation request from ${guest.first_name} ${guest.last_name || ''} `
    + `${reference ? `(${reference}) ` : ''}for ${formatDate(booking.check_in_date)} to `
    + `${formatDate(booking.check_out_date)}. ${reason ? `Reason: ${reason}. ` : ''}`
    + `${refund ? `Policy refund: ${refund.pct}%.` : ''} Nothing changed — action in the dashboard.`;

  return sendEmail({
    to: KYLE_EMAIL, from: FROM_BOOKINGS, subject, html, text,
    reply_to: guest.email,      // so replying goes straight to the guest
  });
}

// ════════════════════════════════════════════════════════
// TEMPLATE 16 — Booking changed (to guest)
// ════════════════════════════════════════════════════════
// Shows what moved, old value beside new, plus any money implication.
export async function sendBookingChanged({
  guest, booking, changes, note, balance_due, overpaid, amount_received,
}) {
  const reference = booking?.confirmation_id || booking?.request_id || '';
  const subject   = `Your reservation has been updated — ${PROPERTY_NAME}`;

  const rows = (changes || []).map(c => `
      <tr>
        <td style="padding:8px 10px;border-bottom:1px solid rgba(46,95,163,0.15);
                   color:#A8C4E0;font-size:13px;">${c.field}</td>
        <td style="padding:8px 10px;border-bottom:1px solid rgba(46,95,163,0.15);
                   color:#7A90AE;font-size:13px;text-decoration:line-through;">${c.from}</td>
        <td style="padding:8px 10px;border-bottom:1px solid rgba(46,95,163,0.15);
                   color:#F4F7FB;font-size:13px;"><strong>${c.to}</strong></td>
      </tr>`).join('');

  const airbnbPaid = booking?.payment_status === 'external' || booking?.collected_by === 'airbnb';
  const moneyLine = airbnbPaid
      ? `<p>Payment for this stay was collected by Airbnb. Nothing is due to us.</p>`
      : balance_due > 0
      ? `<p><strong>Balance now due: ${money(balance_due)}</strong>${
          amount_received ? ` (${money(amount_received)} received so far)` : ''
        }. We will send a payment request shortly.</p>`
      : overpaid > 0
        ? `<p><strong>You have overpaid by ${money(overpaid)}.</strong> We will
           refund the difference to your original card.</p>`
        : `<p>No further payment is needed &mdash; your reservation is paid in full.</p>`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${emailStyles}</head>
<body><div class="wrapper">
  <div class="header">
    <div class="header-title">Reservation Updated</div>
    <div class="header-sub">${PROPERTY_NAME}</div>
  </div>
  <div class="body">
    <div class="greeting">Hi <em>${guest.first_name}</em>,</div>
    <p>Your reservation${reference ? ` <strong>${reference}</strong>` : ''} has been
       updated. Here is exactly what changed:</p>

    <table style="width:100%;border-collapse:collapse;margin:16px 0;
                  background:rgba(46,95,163,0.08);border-radius:4px;">
      <tr>
        <th style="text-align:left;padding:8px 10px;font-size:11px;letter-spacing:1px;
                   text-transform:uppercase;color:#5B8DD9;">Item</th>
        <th style="text-align:left;padding:8px 10px;font-size:11px;letter-spacing:1px;
                   text-transform:uppercase;color:#5B8DD9;">Was</th>
        <th style="text-align:left;padding:8px 10px;font-size:11px;letter-spacing:1px;
                   text-transform:uppercase;color:#5B8DD9;">Now</th>
      </tr>
      ${rows}
    </table>

    ${note ? `<p style="background:rgba(46,95,163,0.10);border-left:3px solid #5B8DD9;
              padding:12px 14px;border-radius:3px;font-size:13px;line-height:1.7;
              color:#A8C4E0;margin:16px 0;">${note}</p>` : ''}

    <div class="info-card">
      <table class="info">
        <tr><td class="label">Check-In</td><td class="value">${formatDate(booking.check_in_date)} after 4:00 PM</td></tr>
        <tr><td class="label">Check-Out</td><td class="value">${formatDate(booking.check_out_date)} by 11:00 AM</td></tr>
        <tr><td class="label">Guests</td><td class="value">${booking.num_guests}</td></tr>
        <tr><td class="label">Total</td><td class="value"><strong>${airbnbPaid ? 'Paid through Airbnb' : money(booking.quoted_total)}</strong></td></tr>
      </table>
    </div>

    ${moneyLine}

    <p style="font-size:13px;color:#7A90AE;">
      If anything here looks wrong, reply to this email and we will sort it out.
    </p>
  </div>
  <div class="footer"><p>${PROPERTY_NAME}</p></div>
${booking && booking.party_notice ? booking.party_notice : ''}</div></body></html>`;

  const text = `Your reservation${reference ? ` ${reference}` : ''} has been updated. `
    + (changes || []).map(c => `${c.field}: ${c.from} -> ${c.to}`).join('. ') + '. '
    + (airbnbPaid ? 'Payment was collected by Airbnb. Nothing is due to us.'
       : balance_due > 0 ? `Balance now due: ${money(balance_due)}.`
       : overpaid > 0 ? `You have overpaid by ${money(overpaid)}; we will refund it.`
       : 'No further payment needed.')
    + (note ? ` Note: ${note}` : '');

  return sendEmail({ to: guest.email, from: FROM_BOOKINGS, subject, html, text });
}


// ════════════════════════════════════════════════════════════
//  ADDITIONAL GUESTS
// ════════════════════════════════════════════════════════════
/**
 * A reservation can carry other people besides whoever booked it —
 * a partner, the friends travelling with them, a parent helping
 * organise. They receive the same arrival information and reminders,
 * but no portal login and, by default, no door code.
 *
 * WHY THE DOOR CODE IS HELD BACK:
 *   The addresses on that list are typed in by someone else and
 *   never verified. One mistyped character would send a stranger
 *   the address, the dates the house is occupied, and the code to
 *   open the front door. Flip
 *   system_settings.share_door_code_with_additional_guests to true
 *   if you decide otherwise.
 *
 * WHAT NEVER FANS OUT (just don't call this for them):
 *   payment requests, account setup, PIN chosen, PIN reset, and
 *   anything addressed to Kyle.
 */

/**
 * Everyone on a booking who should be emailed, excluding the
 * primary guest.
 *
 * Returns [] on ANY failure — a missing table, a database blip, a
 * booking with nobody else on it. An extra recipient must never be
 * the reason the primary guest's email does not go out.
 *
 * @param {string} bookingId
 * @returns {Promise<Array<{first_name:string,last_name:string,email:string}>>}
 */
export async function additionalGuestsFor(bookingId) {
  if (!bookingId) return [];
  try {
    const { supabase } = await import('./supabase.js');
    const { data, error } = await supabase
      .from('booking_guests')
      .select('first_name, last_name, email')
      .eq('booking_id', bookingId)
      .eq('receives_email', true);

    if (error) {
      // Most likely db/additional-guests.sql has not been run yet.
      console.warn('[email] additional guests unavailable:', error.message);
      return [];
    }
    return data || [];
  } catch (err) {
    console.warn('[email] additional guests lookup threw:', err.message);
    return [];
  }
}

/** Whether the door code may go to additional guests. Defaults to no. */
async function mayShareDoorCode() {
  try {
    const { supabase } = await import('./supabase.js');
    const { data, error } = await supabase
      .from('system_settings')
      .select('share_door_code_with_additional_guests')
      .eq('id', 1)
      .single();
    if (error) return false;
    return !!data?.share_door_code_with_additional_guests;
  } catch {
    return false;
  }
}

/**
 * Send one of the templates above to the primary guest and then to
 * every additional guest on the booking.
 *
 * The primary send happens first and is returned as-is, so callers
 * that only check for success behave exactly as they did before.
 *
 * Additional guests get the same template with the door code
 * blanked (unless the setting allows it) — the templates already
 * skip the PIN block when it is empty, and show a short line telling
 * them who to ask instead.
 *
 * @param {Function} template  e.g. sendWelcomeEmail
 * @param {{guest:object, booking:object}} payload
 * @returns {Promise<{primary:object, additional:Array}>}
 */
export async function sendToParty(template, { guest, booking, ...rest }) {
  // A missing address or the shared Airbnb inbox is not a failure of
  // the mail provider. Callers that check `skipped` should not retry.
  const primary = isDeliverableGuestEmail(guest?.email)
    ? await template({ guest, booking, ...rest })
    : {
        success: false,
        skipped: true,
        error: 'No deliverable guest email, so nothing was sent.',
      };

  const others = await additionalGuestsFor(booking?.id);
  if (!others.length) return { primary, additional: [] };

  const shareCode  = await mayShareDoorCode();
  const primaryName = [guest?.first_name, guest?.last_name].filter(Boolean).join(' ')
                      || 'the person who booked';

  /*
    Everyone on this list was added by someone else — they never handed us
    their address themselves. So every email they receive says who put them
    there and how to stop, rather than arriving unexplained from a business
    they have no relationship with. This is also what makes the promise in
    the privacy policy true.
  */
  const notice = `
    <div style="margin-top:28px;padding-top:16px;border-top:1px solid rgba(46,95,163,0.25);
                font-size:12px;line-height:1.7;color:#7A90AE;">
      You're receiving this because <strong style="color:#A8C4E0;">${primaryName}</strong>
      added you to their reservation at Generations Getaway, so you'd have the
      arrival details and reminders for the stay. We'll only ever write to you
      about this booking &mdash; you are not on any mailing list. To stop these,
      reply to this email and we'll take you off straight away.
    </div>`;

  const results = [];
  for (const person of others) {
    if (!isDeliverableGuestEmail(person?.email)) {
      results.push({ email: person?.email || '', success: false, skipped: true });
      continue;
    }
    try {
      /*
         The door code now lives on the guest. An additional guest is a
         booking_guests row and has no door_pin of their own, so they are
         masked by default — which is the behaviour we want. When the
         setting allows sharing, the primary guest's code is handed down
         explicitly. booking.yale_pin_code is still blanked alongside it
         so the old fallback cannot leak the code either.
      */
      const theirBooking = shareCode
        ? { ...booking, party_notice: notice }
        : { ...booking, yale_pin_code: null, pin_withheld_to: primaryName,
            party_notice: notice };

      const theirGuest = shareCode
        ? { ...person, id: null, door_pin: doorPin(guest, booking) }
        : { ...person, id: null, door_pin: null };

      const res = await template({
        guest:   theirGuest,
        booking: theirBooking,
        ...rest,
      });
      results.push({ email: person.email, success: !!res?.success });
    } catch (err) {
      // One bad address must not stop the rest of the party.
      console.warn(`[email] additional guest ${person.email} failed:`, err.message);
      results.push({ email: person.email, success: false, error: err.message });
    }
  }

  return { primary, additional: results };
}

// ════════════════════════════════════════════════════════
// Stay confirmation sent by an admin (Add Booking checkbox, or the
// Send / Resend confirmation button on an existing booking).
// The template lives in ./stay-confirmation.js; it uses the same
// styles and the same bookings@ sender as "Booking Approved".
// ════════════════════════════════════════════════════════
export async function sendStayConfirmation({ guest, booking }) {
  const { buildStayConfirmation } = await import('./stay-confirmation.js');
  const { subject, html, text } = buildStayConfirmation({ guest, booking, emailStyles });
  return sendEmail({ to: guest?.email, from: FROM_BOOKINGS, subject, html, text });
}
